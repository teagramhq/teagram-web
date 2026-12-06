type MonthSectionScrollPosition = {
  offset: number,
  height: number
};

export function getDatePickerNavigationScrollTop(section: MonthSectionScrollPosition, viewportHeight: number) {
  const centerOffset = Math.max(0, (viewportHeight - section.height) / 2);
  return Math.max(0, section.offset - centerOffset);
}
