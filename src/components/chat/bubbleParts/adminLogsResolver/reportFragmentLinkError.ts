export default function reportFragmentLinkError() {
  // Load the toast only on failure to keep it off the admin log's startup path.
  void import('@components/toast').then(({toastNew}) => toastNew({langPackKey: 'Error.AnError'}));
}
