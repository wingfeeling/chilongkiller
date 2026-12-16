# 赤龍斬

手機 AR 斬龍遊戲（Android Chrome，需支援 WebXR）。電腦瀏覽器會自動進入模擬場景。

## 上傳方式
把整個 `chilong` 資料夾放進 GitHub 儲存庫（例如放在根目錄），開啟 GitHub Pages 後，網址是：
`https://<你的帳號>.github.io/<儲存庫名稱>/chilong/`

AR 和麥克風都需要 https，GitHub Pages 本身就是 https。

## 檔案
- `index.html`：頁面
- `js/game.js`：遊戲主程式（規則數字都在最上面的 `RULE`）
- `js/dragon.js`：邪龍 3D 模型
- `js/common.js`：音效引擎、戰鬥配樂
- `js/config.js`：Firebase 登入設定（沒設定時首頁只有「開始」按鈕）
- `img/story-v2.jpg`：故事圖
- `audio/`：故事配樂、戰鬥配樂
- `audio/sfx/`：出劍、劍飛行、火球噴出、火球飛行、爆炸音效（缺檔時會自動改用即時合成音）

## 配樂
- 故事配樂：管樂合奏《不良思緒漸漸散去》（Bad Thoughts Fade Away），作曲 Peter Bruno，音樂來源：正見網・天音網（https://big5.zhengjian.org/node/305115），正見網版權所有 ©1999-2026 ZHENGJIAN.ORG
- 戰鬥配樂：葛利格（Edvard Grieg）《山魔王的大殿》（In the Hall of the Mountain King，《皮爾金組曲》第一號 Op. 46 第四曲），Musopen 交響樂團演奏。作曲與錄音皆為公眾領域（Public Domain），來源：Wikimedia Commons（https://commons.wikimedia.org/wiki/File:Grieg_-_Peer_Gynt_Suite_No._1,_Op._46_-_IV._In_the_Hall_of_the_Mountain_King_(Musopen_Symphony).flac）。檔案 `audio/battle-mountain-king.mp3` 已剪成「漸強前奏＋無縫循環段」

## 版權
© 2026 wingfeeling 版權所有

## 開始前的安全須知與免責聲明
- 打開網頁會先跳出「安全須知＋免責聲明」，玩家要勾選同意、按「我同意，開始」才能進入（同一個分頁只問一次）。
- 安全須知只在這裡出現一次（作戰須知頁不再重複）。

## 首頁與結束畫面
- 首頁主視覺：出鞘的「滅邪」古劍（金光流動）、劍鞘，以及《九評共產黨》書本（主視覺圖：`img/hero.jpg`，金光、劍身流光與火星為網頁動畫）。
- 勝利畫面：「法輪功大事記」「九評共產黨」按鈕。
- 失敗畫面：「再一回合」「再看一次故事」「法輪功大事記」「九評共產黨」按鈕。
