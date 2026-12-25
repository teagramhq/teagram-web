import type {ChatRights} from '@appManagers/appChatsManager';
import type {MyDocument} from '@appManagers/appDocsManager';
import type {SendFileDetails, UploadedRichMessageMedia} from '@appManagers/appMessagesManager';
import type {AnimationItemGroup} from '@components/animationIntersector';
import type {RichMessageMediaInsertOptions, SendFileParams, WillAttachType} from '@components/popups/newMedia';
import type wrapMediaSpoiler from '@components/wrappers/mediaSpoiler';
import type wrapVideo from '@components/wrappers/video';
import type {concealMediaSpoilerWithAnimation} from '@components/wrappers/mediaSpoiler';
import type {toastNew} from '@components/toast';
import type scaleMediaElement from '@helpers/canvas/scaleMediaElement';
import type {MediaSize} from '@helpers/mediaSize';
import type {renderImageFromUrlPromise} from '@helpers/dom/renderImageFromUrl';
import type {Middleware} from '@helpers/middleware';
import type {ObjectURLScope} from '@helpers/objectUrl';
import type onMediaLoad from '@helpers/onMediaLoad';
import type {DocumentAttribute, MessageEntity, Photo, PhotoSize} from '@layer';
import type {i18n, LangPackKey} from '@lib/langPack';
import type {AppManagers} from '@lib/managers';
import type {ThumbCache} from '@lib/storages/thumbs';
import {getPreviewBytesFromURL} from '@helpers/bytes/getPreviewURLFromBytes';
import {makeMediaSize} from '@helpers/mediaSize';
import {THUMB_TYPE_FULL} from '@appManagers/constants';
import {readMislabeledGif} from '@helpers/canvas/photoUploadPreparation';

// * asked before the encoder is loaded, which a file that goes as it is never needs
export {readPhotoPreparation} from '@helpers/canvas/photoUploadPreparation';

// Parts of the send popup needed only once it is in use. The popup is part of the startup bundle
// and these need not be. Helpers that startup code also uses are passed in:
// importing them here can make the bundler move them into another startup chunk.

type MediaTitleKind = 'gif' | 'photo' | 'video' | 'file';

const SEND_TITLE_KEYS: {[kind in MediaTitleKind]: LangPackKey} = {
  gif: 'PreviewSender.SendGif',
  photo: 'PreviewSender.SendPhoto',
  video: 'PreviewSender.SendVideo',
  file: 'PreviewSender.SendFile'
};

const REPLACE_TITLE_KEYS: {[kind in MediaTitleKind]: LangPackKey} = {
  gif: 'ReplaceGIF',
  photo: 'ReplacePhoto',
  video: 'ReplaceVideo',
  file: 'ReplaceFile'
};

function getTitleSubject(gif: boolean, type: WillAttachType, files: File[], getMimeType: (file: File) => string): [MediaTitleKind, number] {
  if(gif) {
    return ['gif', 1];
  }

  if(type === 'document') {
    return ['file', files.length];
  }

  let foundPhotos = 0, foundVideos = 0, foundFiles = 0;
  files.forEach((file) => {
    const mimeType = getMimeType(file);
    if(mimeType === 'image/gif') ++foundVideos; // gifs are sent converted to videos
    else if(mimeType.startsWith('image/')) ++foundPhotos;
    else if(mimeType.startsWith('video/')) ++foundVideos;
    else ++foundFiles;
  });

  if([foundPhotos, foundVideos, foundFiles].filter((n) => n > 0).length > 1) {
    return ['file', files.length];
  }

  if(foundPhotos) return ['photo', foundPhotos];
  if(foundVideos) return ['video', foundVideos];
  return ['file', foundFiles];
}

/** The popup's title: what is about to be sent, or what is being replaced. */
export function mediaTitle(options: {
  gif: boolean,
  type: WillAttachType,
  files: File[],
  editing: boolean,
  getMimeType: (file: File) => string,
  i18n: typeof i18n
}) {
  const {gif, type, files, editing, getMimeType, i18n} = options;
  const [kind, count] = getTitleSubject(gif, type, files, getMimeType);

  // nothing is being sent here — the one attachment takes the place of the
  // message's current media, so the title names that instead of a count
  return editing ? i18n(REPLACE_TITLE_KEYS[kind]) : i18n(SEND_TITLE_KEYS[kind], [count]);
}

/** The restriction that keeps one of these files from being sent, if any does. */
export function findSendRestriction<T extends {file?: any, isAnimated?: boolean}>(
  group: T[],
  isMedia: boolean,
  canSend: Partial<Record<ChatRights, boolean>>,
  types: {audio: Set<string>, image: Set<string>, video: Set<string>},
  getMimeType: (file: T['file']) => string,
  canConvertMov: (file: T['file']) => boolean,
  isMediaFile: (file: T['file']) => boolean
): LangPackKey | undefined {
  const restrictions = group.map((params) => {
    const isVideoFile = () => types.video.has(getMimeType(params.file)) || canConvertMov(params.file);
    const a: [Set<string> | (() => boolean), LangPackKey, ChatRights][] = [
      [types.audio, 'GlobalAttachAudioRestricted', 'send_audios'],
      [() => !isMediaFile(params.file), 'GlobalAttachDocumentsRestricted', 'send_docs']
    ];

    if(isMedia) {
      a.unshift(
        [types.image, 'GlobalAttachPhotoRestricted', 'send_photos'],
        [() => isVideoFile() && params.isAnimated, 'GlobalAttachGifRestricted', 'send_gifs'],
        [isVideoFile, 'GlobalAttachVideoRestricted', 'send_videos']
      );
    }

    const found = a.find(([verify]) => {
      return typeof(verify) === 'function' ? verify() : verify.has(getMimeType(params.file));
    });

    if(found) {
      return canSend[found[2]] ? undefined : found[1];
    }

    return (!isMedia && !canSend.send_docs && 'GlobalAttachDocumentsRestricted') || undefined;
  });

  return restrictions.find(Boolean) as LangPackKey | undefined;
}

/** Uploads the popup's files into the rich message being written. */
export async function insertRichMessageMedia(options: {
  richMessageInsert: RichMessageMediaInsertOptions,
  caption: string,
  entities: MessageEntity[],
  sendFileDetails: SendFileDetails[],
  group: boolean,
  peerId: PeerId,
  managers: AppManagers,
  button: HTMLButtonElement,
  toast: (langPackKey: LangPackKey) => void,
  onInserted: () => void
}) {
  const {richMessageInsert, caption, entities, sendFileDetails, group, peerId, managers, button, toast, onInserted} = options;
  button.disabled = true;
  try {
    const media: UploadedRichMessageMedia[] = await Promise.all(sendFileDetails.map((sendFileDetails) => (
      managers.appMessagesManager.uploadRichMessageMedia({
        peerId,
        sendFileDetails
      })
    )));
    await richMessageInsert.onInsert({
      caption,
      entities,
      grouped: group && media.length > 1,
      media
    });
    onInserted();
  } catch(err) {
    console.error('rich message media upload error', err);
    toast('Error.AnError');
    button.disabled = false;
  }
}

/** Covers an item with the blurred preview that a spoiler is sent with. */
export async function applyMediaSpoiler(options: {
  item: SendFileParams,
  cover: SendFileParams['cover'],
  spoilerToggle: HTMLElement,
  noAnimation: boolean,
  middleware: Middleware,
  animationGroup: AnimationItemGroup,
  scale: typeof scaleMediaElement,
  wrap: typeof wrapMediaSpoiler,
  conceal: typeof concealMediaSpoilerWithAnimation
}) {
  const {item, cover, spoilerToggle, noAnimation, middleware, animationGroup, scale, wrap, conceal} = options;
  const {width: widthStr, height: heightStr} = item.itemDiv.style;

  let width: number, height: number;
  if(item.itemDiv.classList.contains('album-item')) {
    const {width: containerWidthStr, height: containerHeightStr} = item.itemDiv.parentElement.style;
    const containerWidth = parseInt(containerWidthStr);
    const containerHeight = parseInt(containerHeightStr);

    width = +widthStr.slice(0, -1) / 100 * containerWidth;
    height = +heightStr.slice(0, -1) / 100 * containerHeight;
  } else {
    width = parseInt(widthStr);
    height = parseInt(heightStr);
  }

  const {url} = await scale({
    media: item.itemDiv.firstElementChild as HTMLImageElement,
    boxSize: makeMediaSize(40, 40),
    mediaSize: makeMediaSize(width, height),
    toDataURL: true,
    quality: 0.2
  });

  const strippedBytes = getPreviewBytesFromURL(url);
  const photoSize: PhotoSize.photoStrippedSize = {
    _: 'photoStrippedSize',
    bytes: strippedBytes,
    type: 'i'
  };

  item.strippedBytes = strippedBytes;

  const photo: Photo.photo = {
    _: 'photo',
    sizes: [
      photoSize
    ],
    id: 0,
    access_hash: 0,
    date: 0,
    dc_id: 0,
    file_reference: [],
    pFlags: {}
  };

  const mediaSpoiler = await wrap({
    middleware,
    width,
    height,
    animationGroup,
    media: photo
  });

  // * taken off again while this was being made, or made already
  if(!middleware() || item.cover !== cover || cover.preview) {
    return;
  }

  cover.preview = mediaSpoiler;
  const animation = !noAnimation ?
    conceal({
      mediaSpoiler,
      canAnimate: middleware
    }) :
    undefined;
  item.itemDiv.append(mediaSpoiler);
  if(animation) {
    await animation;
    if(!middleware()) return;
  }

  if(spoilerToggle) {
    spoilerToggle.dataset.toggled = 'true';
    delete spoilerToggle.dataset.disabled;
  }
}

export function toastFailedPhoto(params: SendFileParams, decoded: boolean, toast: typeof toastNew) {
  toast({
    // * a photo that didn't decode has no size on screen, so there's nothing to remove it by
    langPackKey: decoded ? 'Teagram.Media.PhotoPreparationFailed' : 'Teagram.Media.PhotoUnreadable',
    // * a saved GIF is a document, which keeps its name elsewhere
    langPackArguments: [(params.file as File).name || (params.file as MyDocument).file_name]
  });
}

/** Puts a GIF declared as something else under its own type, its item emptied to be attached again. */
export async function retypeGif(files: File[], params: SendFileParams) {
  const gif = await readMislabeledGif(params.file as File);
  if(!gif) return false;
  const index = files.indexOf(params.file as File);
  if(index !== -1) files[index] = gif;
  params.file = gif;
  params.itemDiv.replaceChildren();
  return true;
}

/** The message a file is previewed as when it is sent as a file. */
export async function prepareDocumentPreview(options: {
  params: SendFileParams,
  file: File,
  isPhoto: boolean,
  isAudio: boolean,
  render: typeof renderImageFromUrlPromise,
  scale: (image: HTMLImageElement, mimeType: MTMimeType, file: Blob, objectURLs: ObjectURLScope) => Promise<{url: string}>,
  onLoad: typeof onMediaLoad
}) {
  const {params, file, isPhoto, isAudio, render, scale, onLoad} = options;
  const attributes: DocumentAttribute[] = [];

  let img: HTMLImageElement;
  if(isPhoto && params.objectURL) {
    img = new Image();
    img.alt = '';
    await render(img, params.objectURL);
    // * only the preview: a file goes out as it is
    const scaled = await scale(img, file.type as MTMimeType, file, params.objectURLs).catch((err) => {
      console.error('file preview error', file.name, err);
    });
    if(scaled) {
      params.objectURL = scaled.url;
    }
  }

  if(isAudio && params.objectURL) {
    try {
      // * get audio duration
      const audio = new Audio();
      audio.src = params.objectURL;
      audio.muted = true;
      audio.autoplay = true;
      await onLoad(audio);
      params.duration = audio.duration;
      attributes.push({
        _: 'documentAttributeAudio',
        duration: params.duration,
        pFlags: {}
      });
    } catch(err) {
      console.error('audio loading error', err);
    }
  }

  const doc: MyDocument = {
    _: 'document',
    file,
    file_name: file.name || '',
    size: file.size,
    type: isAudio ? 'audio' : (isPhoto ? 'photo' : undefined),
    access_hash: 0,
    attributes,
    date: 0,
    dc_id: 0,
    file_reference: [],
    id: 0,
    pFlags: {},
    duration: params.duration
  };

  let cacheContext: ThumbCache;
  if(params.objectURL) {
    cacheContext = {
      url: params.objectURL,
      downloaded: file.size,
      type: THUMB_TYPE_FULL
    };
  }

  const message = {
    _: 'message',
    pFlags: {
      is_outgoing: true
    },
    mid: 0,
    peerId: 0,
    media: {
      _: 'messageMediaDocument',
      document: doc
    }
  } as any;

  return {message, cacheContext, img};
}

// * by the edited blob, so one edit is one file however often it is asked for
const editedFiles = new WeakMap<Blob, File>();

/** The media editor's result as a file, named after the one that was edited. */
export function wrapMediaEditorBlobInFile(originalFile: File, editedBlob: Blob, isVideo: boolean) {
  if(editedFiles.has(editedBlob)) return editedFiles.get(editedBlob);

  let name = originalFile.name;

  const imageTypeToExtMap: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp'
  };

  if(isVideo) name = name.replace(/\.[^.]+$/, '.mp4');
  else if(editedBlob.type in imageTypeToExtMap) {
    const ext = '.' + imageTypeToExtMap[editedBlob.type];
    name = name.replace(/\.[^.]+$/, ext);
    if(!name.endsWith(ext)) name = name.replace(/\.+$/, '') + ext;
  }

  const result = new File([editedBlob], name, {type: editedBlob.type});
  editedFiles.set(editedBlob, result);

  return result;
}

/** Draws a saved GIF into its item. */
export async function attachGifDocument(options: {
  params: SendFileParams,
  size: MediaSize,
  animationGroup: AnimationItemGroup,
  wrapVideo: typeof wrapVideo,
  i18n: typeof i18n
}) {
  const {params, size, animationGroup, wrapVideo, i18n} = options;
  const itemDiv = params.itemDiv;
  itemDiv.classList.add('popup-item-media');

  const doc = params.file as MyDocument;
  params.width = doc.w;
  params.height = doc.h;
  params.duration = doc.duration;
  params.isAnimated = true;

  itemDiv.style.width = size.width + 'px';
  itemDiv.style.height = size.height + 'px';

  const loadPromises: Promise<any>[] = [];
  await wrapVideo({
    doc,
    container: itemDiv as HTMLDivElement,
    boxWidth: size.width,
    boxHeight: size.height,
    lazyLoadQueue: null,
    noInfo: true,
    group: animationGroup,
    middleware: params.middlewareHelper.get(),
    withoutPreloader: true,
    loadPromises
  });

  await Promise.all(loadPromises);

  const gifLabel = i18n('AttachGif');
  gifLabel.classList.add('video-time');
  itemDiv.append(gifLabel);

  return params;
}
