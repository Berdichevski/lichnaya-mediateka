import type { ComponentPropsWithoutRef } from 'react';

/** Keep native keyboard/touch menus, but reserve a consistent inset for the chevron. */
export default function NativeSelect(props: ComponentPropsWithoutRef<'select'>) {
  return <span className="select-wrap"><select {...props} /></span>;
}
