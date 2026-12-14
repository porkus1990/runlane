import type { ComponentType } from 'react';

/** A block on the settings page; each file in `src/settings/` default-exports one. */
export interface SettingsSection {
  /** `<area>:<key>` */
  titleKey: string;
  order: number;
  ownerOnly?: boolean;
  component: ComponentType;
}

export const defineSection = (section: SettingsSection): SettingsSection => section;
