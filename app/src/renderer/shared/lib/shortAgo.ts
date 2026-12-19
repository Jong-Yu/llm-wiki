/** 알림·할 일처럼 시각이 있는 항목은 ‘3분 전’처럼 짧게 보여 줍니다(시안 TD). */
export function shortAgo(value: string, now: number = Date.now()): string {
  const time = Date.parse(value);
  if (Number.isNaN(time)) return '';
  const minutes = Math.max(0, Math.round((now - time) / 60000));
  if (minutes < 1) return '방금';
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  return hours < 48 ? '어제' : `${Math.round(hours / 24)}일 전`;
}
