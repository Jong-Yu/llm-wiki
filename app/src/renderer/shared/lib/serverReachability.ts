import { createContext, useContext } from 'react';

/** 앱이 확인한 서버 끊김 여부입니다. 화면이 자기 자리에서 안내할 때 씁니다. */
export const ServerUnreachableContext = createContext(false);

/** 서버와 연결이 끊긴 상태인지 읽습니다. 연결 확인 자체는 앱 틀이 맡습니다. */
export function useServerUnreachable(): boolean {
  return useContext(ServerUnreachableContext);
}
