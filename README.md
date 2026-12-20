# 맛집 지도

유튜브·인스타·틱톡에서 본 맛집을 모아 **카카오맵**에서 한눈에 보는 앱이에요.
웹앱(GitHub Pages)과, 그 웹앱을 담은 안드로이드 앱으로 되어 있어요.

## 할 수 있는 것

- 유튜브 링크를 넣고 **정리** 한 번: 설명란의 가게 이름·주소를 읽고 카카오맵에서 위치를 확인해 저장
- 카카오 분류로 카테고리를, 주소로 지역(시·도 → 구)을 자동 정리
- 유튜브 앱에서 **공유 → 맛집 지도**로 보내면 바로 정리 (설명란은 앱에서만 읽을 수 있어요)
- 필터(전체 / 가보고 싶음 / 다녀옴 / 종류별), 다녀옴 표시, 내 메모
- 카카오맵 장소 페이지·길찾기, 네이버 지도로 바로 열기
- **▶ 영상 보기**: 가게 카드·상세에서 앱을 나가지 않고 유튜브 영상을 바로 재생(타임스탬프가 있으면 그 시각부터). 임베드가 막힌 영상은 모달의 **유튜브에서 열기**로 열어요
- **Gemini API 키**(선택): 설명란에 가게 정보가 없거나 설명란이 비어 있어도 Gemini가 영상·음성 내용을 직접 보고 맛집을 찾아요 (설정 → **AI 연결**)
- 백업 복사·붙여넣기 (데이터는 기기 안에만 저장돼요)
- **앱 안에서 업데이트**: 화면은 새 버전이 올라오면 알림 → 새로고침, 앱(APK)은 새 릴리스가 나오면 받아서 설치

## 처음 한 번 설정

### 1. GitHub Pages 켜기
저장소 **Settings → Pages → Build and deployment → Source**를 **GitHub Actions**로 바꿔 주세요.
(업데이트 확인과 Pages 때문에 저장소는 **공개(public)** 여야 해요.)

### 2. 카카오 JavaScript 키 넣기
1. [카카오 개발자](https://developers.kakao.com) → 내 애플리케이션 → 애플리케이션 추가
2. **앱 키**에서 **JavaScript 키** 복사
3. **플랫폼 → Web → 사이트 도메인**에 `https://<GitHub아이디>.github.io` 등록
4. **카카오맵** 사용 설정을 **ON** (제품 설정 → 카카오맵)
5. 이 저장소 **Settings → Secrets and variables → Actions → Variables** 에 `KAKAO_JS_KEY` 이름으로 키 저장
6. **Actions → 웹 배포 → Run workflow**로 다시 배포

키를 저장소에 넣지 않고 앱의 **설정(톱니바퀴)**에 직접 넣어도 돼요.
JavaScript 키는 원래 웹페이지에 공개되는 키이고, 등록한 도메인에서만 작동해요.

### 3. 안드로이드 앱 설치
**Releases**에서 최신 `matjip-map.apk`를 휴대폰으로 받아 설치하세요. ("출처를 알 수 없는 앱" 허용이 필요해요.)
그다음부터는 앱이 켜질 때 새 버전을 알아서 확인해요. 설정 → **앱 업데이트 확인**으로 바로 확인할 수도 있어요.

### 4. (선택) Claude API 키
앱 **설정 → AI 연결 → 고급 설정**에 Claude API 키를 넣으면 링크만으로 바로 정리해요. 키는 그 기기에만 저장되고 api.anthropic.com으로만 보내져요. 사용한 만큼 요금이 나가요.
키는 [Claude Console](https://platform.claude.com)에서 만들 수 있어요.

### 5. (선택) Gemini API 키
앱 **설정 → AI 연결**에서 Gemini API 키를 넣으면, 영상 설명란에서 가게를 못 찾거나 설명란이 비었을 때 **Gemini가 유튜브 영상의 화면·음성을 직접 분석**해 맛집을 찾아요.
키는 [Google AI Studio](https://aistudio.google.com/apikey)에서 무료로 발급받을 수 있어요(모델 기본값 `gemini-helium`, 무료 등급에서도 사용 가능).
키는 그 기기에만 저장되고 `generativelanguage.googleapis.com`으로만 `x-goog-api-key` 헤더로 보내져요. **연결 테스트** 버튼으로 키와 모델을 바로 확인할 수 있어요.

## 업데이트는 어떻게 나가나요

| 바꾼 곳 | 자동으로 일어나는 일 | 사용자에게 |
|---|---|---|
| `web/` | Pages에 다시 배포 | 앱·웹 상단에 "새 버전이 나왔어요" → 업데이트 |
| `android/` | APK 빌드 후 `v1.0.<번호>` 릴리스 | 앱을 켜면 "새 버전" 창 → 받아서 설치 |

## 서명 키
릴리스 APK는 `android/keystore/matjip.jks`로 서명돼요. 업데이트가 설치되려면 매번 같은 키로 서명해야 해서 저장소에 넣어 두었어요.
업데이트는 이 저장소의 Releases에서만 받으므로 위험은 작지만, 키를 비공개로 두고 싶다면
저장소 Secrets에 `KEYSTORE_BASE64`(키 파일 base64), `KEYSTORE_PASSWORD`, `KEY_ALIAS`를 넣으면 그 키를 써요.
**키를 바꾸면 이미 설치한 앱은 지우고 다시 설치해야 해요.** (저장된 맛집은 먼저 백업 복사해 두세요.)

## 폴더

```
web/        웹앱 (index.html, app.js, app.css, extract.js, gemini.js, claude.js)
android/    안드로이드 앱 (WebView + 공유 받기 + 업데이트)
.github/    자동 배포·빌드
```

로컬에서 웹 보기: `cd web && python3 -m http.server` → http://localhost:8000
(카카오맵은 개발자 콘솔에 `http://localhost:8000`도 등록해야 보여요.)
