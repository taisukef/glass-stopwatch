# Glass Stopwatch

SABERA グラスのツル操作で動くストップウォッチ。[webglass-sdk](https://github.com/code4fukui/webglass-sdk) を使い、ブラウザから Web Bluetooth で SABERA に接続します。HTML / CSS / JavaScript だけで作っていて、ビルドは不要です。

## 操作

| 操作 | 待機中 / 停止中 | 計測中 |
| --- | --- | --- |
| タップ | スタート / 再開 | ストップ |
| 長押し（ロングタップ） | リセット | ラップ記録 |

- ダブルタップには何も割り当てていません。
- グラスと画面の上部に、今日の日付・曜日・現在時刻（`yyyy/mm/dd 曜 hh:mm`、24 時間表記）を常に表示します。
- ブラウザ画面の文字盤も、タップ / 長押し（600ms）で同じように操作できます。Space / Enter キーの押しっぱなしでも操作できます。長押しの間は、確定までの進み具合をリングで表示します。

## 実行

Web Bluetooth に対応したブラウザ（Chrome など）で、HTTPS または localhost から開きます。

```sh
python3 -m http.server 8000
```

1. <http://localhost:8000/> を開く
2. 「グラスに接続」を押し、表示されたデバイス一覧から SABERA を選ぶ
3. ツルをタップしてスタート

もう一度ボタンを押すと、グラスをホーム画面に戻してから切断します。

## ファイル構成

| ファイル | 内容 |
| --- | --- |
| `index.html` | 画面の構成（接続ボタン、文字盤、操作ガイド、ラップ一覧） |
| `style.css` | ダークテーマの見た目。状態ごとの色、長押しリング、タップ時のフラッシュ |
| `app.js` | ストップウォッチの処理、SDK を使ったグラスとの通信、画面入力 |

## webglass-sdk について

[webglass-sdk](https://github.com/code4fukui/webglass-sdk) は、ブラウザの Web Bluetooth API で SABERA グラスに接続する ES モジュールです。GitHub Pages で公開されているので、インストールせずに URL から import できます。

```js
import { SaberaClient } from "https://code4fukui.github.io/webglass-sdk/sabera.js";
```

このアプリで使っている API：

| API | 用途 |
| --- | --- |
| `new SaberaClient()` | クライアントの作成 |
| `connect()` | デバイスを選んで接続する。クリックなど、ユーザー操作から呼ぶ必要がある |
| `disconnect()` | 切断 |
| `showScreen(0x47)` | 汎用テキスト画面を開く（`sendText` の前に必要） |
| `showScreen(0x32)` | ホーム画面に戻す |
| `sendText(text)` | 汎用テキスト画面に文字を表示する（改行も使える） |
| `onGesture(cb)` | ツルの操作を受け取る。`cb({ name, code })` の `name` は `tap` / `doubleTap` / `longPress` |
| `disconnected` / `warning` イベント | 切断と、通知を受け取れないときの警告 |

`onGesture` は、グラスからの通知パケット（コマンド `0x82`）を SDK が解析して呼び出します。パケットの仕様は [SABERA SDK の Bluetooth コマンド仕様](https://github.com/taisukef/sabera-sdk/blob/main/docs/bluetooth-commands.md) にあります。

## 作り方

### 1. ストップウォッチの状態

状態は `ready`（待機）、`running`（計測中）、`paused`（停止中）の 3 つです。経過時間は次の値から計算します。

- `accumulated`：これまでに止めるまでの合計時間
- `startedAt`：今回スタートした時刻（`performance.now()`）

```js
const elapsed = () =>
  watch.accumulated + (watch.state === "running" ? performance.now() - watch.startedAt : 0);
```

ラップは、その時点の経過時間を配列 `laps` に記録します。ラップごとのタイムは、ひとつ前との差で求めます。

### 2. 操作を 2 つの関数にまとめる

グラスからの操作も画面からの操作も、`tap()` と `longPress()` の 2 つの関数を呼ぶようにしています。入力元が違っても、動きは同じになります。

```js
sabera.onGesture(({ name }) => {
  if (name === "tap") tap();
  else if (name === "longPress") longPress();
});
```

画面の文字盤は `pointerdown` で 600ms のタイマーを始めます。時間が来たら長押し、その前に `pointerup` されたらタップとして扱います。キーボードも同じ仕組みで、`keydown` と `keyup` を使います。

### 3. グラスへの表示

`glassText()` で、状態に合わせた数行のテキストを作ります。1 行目はいつも日付と時刻です。

```
2026/12/18 金 18:30
> 01:23          ← 計測中（1 秒単位）
LAP2 00:41.20    ← 直前のラップ
LONG: LAP
```

```
2026/12/18 金 18:30
|| 01:23.45      ← 停止中（1/100 秒まで）
2 LAPS
TAP:GO LONG:RESET
```

BLE の書き込みは遅いので、`syncGlass()` では次のように送信量を抑えています。

- テキストが変わったときだけ送る（計測中は 1 秒に 1 回、それ以外は時刻が変わる 1 分に 1 回）
- 送るかどうかの確認は `setInterval`（250ms）で行う。`requestAnimationFrame` はタブが裏に回ると止まるが、タイマーなら裏でも動き続ける
- 送信中に次の更新が来たら、最新の 1 件だけを残して、終わってから送る（古い書き込みを溜めない）
- 状態が変わったとき（タップ・長押し）は `showScreen(0x47)` もあわせて送り、別の画面になっていてもテキスト画面に戻す

画面側の表示は `requestAnimationFrame` で毎フレーム更新しているので、1/100 秒まで滑らかに動きます。日付と時刻は `formatClock()` で作り、画面とグラスの両方で使っています。

## カスタマイズ

| 変えたいこと | 場所 |
| --- | --- |
| 長押しと判定する時間 | `app.js` の `LONG_PRESS_MS` |
| グラスに出す文言やレイアウト | `app.js` の `glassText()` |
| 日付・時刻の書式や曜日の表記 | `app.js` の `formatClock()` と `WEEKDAYS` |
| グラスへの送信頻度 | `app.js` の `syncGlass()` |
| ダブルタップに機能を割り当てる | `app.js` の `handleGesture()` |
| 色 | `style.css` の `:root` の変数 |
