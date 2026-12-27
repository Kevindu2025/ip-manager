import { get, put, post, del } from './client';
import type { UserThemeConfig } from '../lib/userTheme';

export function getTheme(): Promise<UserThemeConfig | null> {
  return get<UserThemeConfig | null>('/users/me/theme');
}

export function saveTheme(theme: UserThemeConfig): Promise<UserThemeConfig> {
  return put<UserThemeConfig>('/users/me/theme', theme);
}

export function importThemeFile(file: File): Promise<UserThemeConfig> {
  const form = new FormData();
  form.append('file', file);
  return post<UserThemeConfig>('/users/me/theme/import', form);
}

export function deleteTheme(): Promise<void> {
  return del<void>('/users/me/theme');
}
