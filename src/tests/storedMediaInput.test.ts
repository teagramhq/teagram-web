import {describe, expect, it} from 'vitest';
import {Document, InputMedia} from '@layer';
import {TLSerialization} from '@lib/mtproto/tl_utils';
import getDocumentMediaInput from '@appManagers/utils/docs/getDocumentMediaInput';
import getPhotoMediaInput from '@appManagers/utils/photos/getPhotoMediaInput';
import {MyPhoto} from '@appManagers/appPhotosManager';

// the word that follows the constructor says which optional fields went on the wire
function serializedFlags(input: InputMedia) {
  const serialization = new TLSerialization();
  serialization.storeObject(input, 'InputMedia');
  const bytes = serialization.getBytes(true);
  return new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true);
}

// albums send media stored by messages.uploadMedia, and the server refuses an
// item that carries a self-destruct timer, a zero one included
describe('media input of an already uploaded file', () => {
  const file = {id: '1', access_hash: '2', file_reference: new Uint8Array()};

  it('sends a photo without optional fields', () => {
    expect(serializedFlags(getPhotoMediaInput({_: 'photo', ...file} as unknown as MyPhoto))).toBe(0);
  });

  it('sends a document without optional fields', () => {
    expect(serializedFlags(getDocumentMediaInput({_: 'document', ...file} as unknown as Document.document))).toBe(0);
  });
});
