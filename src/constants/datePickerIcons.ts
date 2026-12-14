import Calendar from '~/icons/calendar.svg?component'
import Down from '~/icons/chevron-down.svg?component'
import Left from '~/icons/chevron-left.svg?component'
import Right from '~/icons/chevron-right.svg?component'
import Up from '~/icons/chevron-up.svg?component'
import Clock from '~/icons/clock.svg?component'

// Both pickers supply their own trigger. These slots cover the calendar,
// month/year overlays and the inline time controls.
export const datePickerIcons = {
  'arrow-left': Left,
  'arrow-right': Right,
  'arrow-up': Up,
  'arrow-down': Down,
  'tp-inline-arrow-up': Up,
  'tp-inline-arrow-down': Down,
  'calendar-icon': Calendar,
  'clock-icon': Clock,
}
