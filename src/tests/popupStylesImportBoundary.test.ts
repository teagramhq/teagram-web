// @vitest-environment node
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const root = resolve(process.cwd(), 'src');
const startupStyles = readFileSync(resolve(root, 'scss/style.scss'), 'utf8');
const popupStyles = readFileSync(resolve(root, 'scss/popups.scss'), 'utf8');
const popupElement = readFileSync(resolve(root, 'components/popups/indexTsx.tsx'), 'utf8');

test('date picker styles are in startup CSS and other popup styles remain on demand', () => {
  expect(startupStyles).toContain('@use "partials/popups/popup";');
  expect(startupStyles).toContain('@use "partials/popups/datePicker";');
  expect(startupStyles).not.toContain('@use "partials/popups/conferenceCall";');
  expect(popupStyles).toContain('@use "partials/popups/conferenceCall";');
  expect(popupStyles).not.toContain('@use "partials/popups/datePicker";');
  expect(popupElement).toMatch(/import\('@\/scss\/popups\.scss'\)/);
  expect(popupElement.indexOf('import(\'@/scss/popups.scss\')'))
    .toBeLessThan(popupElement.indexOf('setShown(true)'));
});
