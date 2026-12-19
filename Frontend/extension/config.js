// 안내문 분석 서버. 사용자가 주소를 넣지 않아도 되도록 확장이 스스로 찾는다.
//  server : 기본 주소. 먼저 여기로 가 본다.
//  pointer: 서버 주소가 바뀌었을 때 새 주소를 적어 두는 공개 파일 ({"server":"http://..."}). 기본 주소가 응답하지 않으면 여기서 새 주소를 읽는다.
// 서버를 껐다 켜서 주소가 바뀌면 pointer 파일 한 줄만 고치면 되고, 확장을 다시 나눠 줄 필요가 없다. 비밀 값은 넣지 않는다.
(function (root) {
  root.Waylo = Object.assign(root.Waylo || {}, { config: {
    server: 'http://54.180.147.168',
    pointer: 'https://raw.githubusercontent.com/skjeon00/WAYLO/main/Frontend/server.json',
  } });
})(typeof globalThis !== 'undefined' ? globalThis : this);
