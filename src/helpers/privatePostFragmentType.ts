// * a private post's link (type 3): `#~Q`, or `#~Y` when it names a server
const PRIVATE_POST = /^#~([QY])[w-z0-9_-]/;

export default function privatePostFragmentType(fragment: string) {
  return PRIVATE_POST.exec(fragment)?.[1] as 'Q' | 'Y';
}
