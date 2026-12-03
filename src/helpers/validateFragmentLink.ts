import {mayLoadFragmentDecoder} from '@helpers/loadFragmentLinks';

export async function validateFragmentLink(fragment: string, isDefaultServer: boolean) {
  if(!mayLoadFragmentDecoder(fragment)) return false;
  const loadDecoder = () => import('@lib/fragmentLink');
  const {isDispatchableFragment} = await loadDecoder().catch(loadDecoder);
  return isDispatchableFragment(fragment, isDefaultServer);
}
