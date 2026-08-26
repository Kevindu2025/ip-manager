import { get, getPaginated } from './client';

export interface UserInfo {
  id: string;
  username: string;
  displayName: string | null;
  role: string;
  isActive: boolean;
}

export function fetchUsers() {
  return getPaginated<UserInfo>('/users', { pageSize: 200 });
}
