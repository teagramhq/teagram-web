// @vitest-environment node
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const root = resolve(process.cwd(), 'src');
const startupStyles = readFileSync(resolve(root, 'scss/style.scss'), 'utf8');
const popupStyles = readFileSync(resolve(root, 'scss/popups.scss'), 'utf8');
const popupElement = readFileSync(resolve(root, 'components/popups/indexTsx.tsx'), 'utf8');

test('popup-specific styles load before a popup is shown, outside the startup stylesheet', () => {
  expect(startupStyles).toContain('@use "partials/popups/popup";');
  expect(startupStyles).not.toMatch(/@use "partials\/popups\/(?!popup")/);
  expect(popupStyles).toContain('@use "partials/popups/conferenceCall";');
  expect(popupElement).toMatch(/import\('@\/scss\/popups\.scss'\)/);
  expect(popupElement.indexOf('import(\'@/scss/popups.scss\')'))
    .toBeLessThan(popupElement.indexOf('setShown(true)'));
});
