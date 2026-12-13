// 모듈 사이 소식 전달. 모듈끼리 서로의 내부를 부르지 않고 이 이름들로 주고받는다.
//
// 이벤트 이름 (payload):
//   recordings      ()                          목록이 새로 왔다 (state.recordings)
//   select          ({ id, seekMs })            통화를 골랐다, 구간을 받기 전
//   segments        ()                          고른 통화의 구간을 새로 받았다 (state.segments)
//   segments-added  ({ offset, segments })      받아쓰기 중 구간이 더 왔다
//   progress        ({ id, doneMs })            받아쓰기 진행
//   status          ()                          get_status 결과가 바뀌었다 (state.status)
//   active-row      ({ index, reason })         현재 행이 바뀌었다 (reason: "play" | "click" | "key" | "seek")
//   player-time     ({ ms })                    재생 위치 (timeupdate 마다)
//   player-state    ({ playing, rate })         재생/멈춤·속도
//   player-loaded   ({ id, durationMs })        오디오를 불러왔다
//   view            ({ name })                  오른쪽 화면이 바뀌었다
//   prefs           (prefs)                     테마·글자 크기가 바뀌었다

const handlers = new Map();

export function on(name, fn) {
  if (!handlers.has(name)) handlers.set(name, new Set());
  handlers.get(name).add(fn);
  return () => handlers.get(name).delete(fn);
}

export function emit(name, payload) {
  for (const fn of handlers.get(name) || []) {
    try {
      fn(payload);
    } catch (err) {
      console.error(`[bus] ${name}`, err);
    }
  }
}
