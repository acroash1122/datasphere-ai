export function clearStoredSession() {
  for (const storage of [sessionStorage, localStorage]) {
    storage.removeItem('ds_token');
    storage.removeItem('ds_user');
  }
}

export function sessionStorageForRead() {
  return sessionStorage.getItem('ds_token') ? sessionStorage : localStorage;
}
