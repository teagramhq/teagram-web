import {getDatePickerNavigationScrollTop} from '@components/popups/datePickerNavigationScroll';

test('navigation centers the target month so the focused title changes', () => {
  expect(getDatePickerNavigationScrollTop({offset: 500, height: 300}, 700)).toBe(300);
  expect(getDatePickerNavigationScrollTop({offset: 100, height: 300}, 700)).toBe(0);
});

test('navigation keeps the target month at its top when it is taller than the viewport', () => {
  expect(getDatePickerNavigationScrollTop({offset: 500, height: 800}, 600)).toBe(500);
});
