import styles from '@/pages/serverFoot.module.scss';

// The last thing in a sign-in card on web.teagram.io: one link that offers the other choice.
// Plain DOM, so the card drawn before the app and the app's own card share it.
export function createServerFoot(onClick: () => void) {
  const element = document.createElement('div');
  element.className = styles.foot;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = styles.link;
  // names the control, for the focus to stay on it as the app's card takes over
  button.dataset.handOver = 'foot';
  button.addEventListener('click', onClick);
  element.append(button);
  return {element, button};
}
