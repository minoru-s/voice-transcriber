# Rizuno（リズノ）

[ブラウザで Rizuno を開く](https://kotonote.availability-calendar.workers.dev/)

パソコンのマイクに向かって話した日本語・英語を、ブラウザ内の Whisper が文字にします。利用登録や API キーは不要です。**文字起こしはこのブラウザに自動保存します。音声は保存しません。**

## 使い方

1. パソコン版の Chrome または Edge で開き、「日本語」か「English」を選びます。初期設定は「内蔵マイク優先」です。機器名から内蔵マイクを判別できないときは、システムの既定のマイクを使います。「入力マイク」で別の機器も選べます。
2. 青い「文字起こしを開始」ボタンを押します。初回は選択したモデルを読み込みます。マイクの使用を許可し、**「文字起こし中」と表示されてから**話してください。
3. 話の区切りごとに文章が表示されます。クリックして修正できます。「停止」を押すと、最後の処理が終わった後に「文字起こしを端末に保存しますか？」と表示されます。「テキストを保存」で TXT ファイルをダウンロードできます。「今はしない」を選んだ場合は「保存済み」の表示を確認してください。
4. 別の文章を作るには「新しい文字起こし」、今の文章に続きを加えるには「ここに追記」を押します。停止中に言語を切り替えて追記することもできます。
5. タイトルは画面上部で変更できます。左の履歴ではタイトルと本文の冒頭 96 文字を検索できます。画面が狭いときは左上のボタンで履歴を開きます。

「全文をコピー」で本文をコピーできます。「書き出す」ではテキスト、時刻付きテキスト、字幕（SRT）を選べます。時刻は文字起こしの開始から各発話までの目安で、一時停止中の時間を除きます。

### 長時間の文字起こし

開始から **150 分で確認が出て、応答がなければ 180 分で自動停止**します。一時停止中の時間や前回までの利用時間は含みません。「文字起こしを続ける」を押すたびに、その時点から確認までの 150 分と自動停止までの 180 分を数え直します。

### アプリとして使う

対応ブラウザがインストール可能と判定したとき（`beforeinstallprompt`）に、アプリの追加を案内します。キャンセルすると、同じブラウザでは 6 か月後の同日（該当日がなければ月末）まで自動表示しません。その間も、インストール可能な場合は「使い方」から「アプリをインストール」を選べます。

公開版では、Service Worker が画面の表示に必要なファイルをキャッシュした後、オフラインでも保存済みの履歴を開けます。音声認識モデルは事前にキャッシュしないため、オフラインでの文字起こしは保証していません。

## モデルの選び方

まずは標準の **Whisper Small** を試してください。初回の読み込み量には、モデルと音声認識に使う WebAssembly を含みます。実際の通信量は圧縮とキャッシュの状態によって変わります。

| モデル | 初回の目安 | 選び方 |
| --- | ---: | --- |
| [Whisper Base](https://huggingface.co/onnx-community/whisper-base) | 約 95 MB | 軽さを優先するときや、処理が追いつかないとき |
| [Whisper Small](https://huggingface.co/onnx-community/whisper-small) | 約 267 MB | 標準設定。長時間の文字起こしにも |
| [Whisper Large v3 Turbo](https://huggingface.co/onnx-community/whisper-large-v3-turbo) | 約 1.1 GB | 短い発話で認識精度を重視するとき。多くのメモリを使い、処理に話した時間の数倍かかる場合あり |

文字起こしの開始時に選んだモデルだけを読み込みます。ブラウザのキャッシュから消えると、次回は再取得します。モデルの変更は次の発話から反映されます。

### 文字起こし中の注意

- 通常は約 0.6 秒の無音で区切ります。話し続けるときは短い間も使い、最長約 14 秒で区切ります。認識速度は端末の CPU や負荷によって変わります。処理待ちが 40 件に達するとマイク入力を一時停止するので、残り件数が減ったら「再開」を押してください。
- 小さな声、雑音、固有名詞、専門用語、発話の切れ目では、誤変換や抜けが起こります。大切な箇所は確認し、必要に応じて修正してください。
- マイクが反応しない場合は、OS とブラウザのマイク権限、入力機器、入力音量を確認してください。文字起こし中にタブを閉じたりパソコンをスリープさせたりすると、未処理の音声が失われます。

## 保存とプライバシー

**音声と文字起こしは外部に送信しません。** 音声は処理中のみメモリに置きます。アプリやモデルの取得時には、配信元の Cloudflare に通常のウェブアクセスが発生します。

履歴はこのブラウザの IndexedDB に保存し、別の端末やブラウザには同期しません。同じブラウザのプロファイルを使う人は履歴を開けます。「保存とプライバシー」で使用量を確認できます。

- **履歴の上限は 100 MB** です。本文、タイトル、時刻、言語などを含む各記録を JSON に変換し、UTF-8 でのバイト数を合計します。モデルは含みません。サイト全体の使用量と上限は[ブラウザによる推定値](https://developer.mozilla.org/ja/docs/Web/API/StorageManager/estimate)です。
- **80 MB から整理を案内**します。上限を超える変更は自動保存できません。「履歴を整理」で不要な記録を削除すると、未保存の変更を再度保存します。「保存済み」になるか確認し、未保存のままならタブを閉じる前に書き出してください。
- アプリは履歴を自動で削除しません。手動で削除した記録は復元できません。サイトデータの消去、空き容量不足、プライベートブラウズの終了などでも[履歴が消える場合があります](https://developer.mozilla.org/ja/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)。大切な記録はファイルにも書き出してください。

### 旧版からの移行

旧版の文字起こしが残っている場合は、処理を停止し、念のため書き出してから**同じタブで**ページを再読み込みしてください。旧版の `sessionStorage` に有効な文字起こしが残っていれば、v2 が「以前の文字起こし」として履歴に取り込みます。重複を防ぐため、取り込み済みのデータの SHA-256 をブラウザに記録します。すでに失われたタブ内のデータは復元できません。

## 開発環境

Node.js 24 と npm を使用します。リポジトリのルートで以下を実行します。

```sh
npm ci --ignore-scripts
npm run dev
```

初回の開発サーバー起動時またはビルド時に、`scripts/prepare.mjs` が **3 モデルすべて**を Hugging Face から取得します。モデルだけで合計約 1.42 GB あり、ビルド時は `dist/` にもコピーされます。通信環境とディスクの空き容量を確認してください。

`scripts/prepare-model.mjs` が固定リビジョンのファイルを取得し、20 MiB を超えるものを分割して SHA-256 を検証します。次回からは検証済みのファイルを再利用します。ブラウザでは Web Worker が分割データを順番に読み、Transformers.js と ONNX Runtime Web で多言語版の量子化モデル（q8）を実行します。

### アプリアイコン

小鳥の位置を調整した原画は [artwork/rizuno.png](artwork/rizuno.png) です。原画を変更したときは Chromium をインストールしてから `node scripts/icons.mjs` を実行すると、タブ、アプリ画面、ホーム画面用の PNG を再生成できます。端末側で切り抜くマスカブルアイコンには、くちばしの先の印まで収まるように余白を加えています。

### ビルドとテスト

```sh
npx playwright install chromium
npm test
npm run build
npm run preview
```

`npm test` は音声の区切りと変換、マイク選択と停止処理、書き出し、履歴の保存・移行を検証します。履歴のテストには Playwright の Chromium を使います。

プレビューを `http://127.0.0.1:4173/` で起動したまま、別のターミナルで次のテストを実行できます。

```sh
node tests/history-check.mjs
node tests/storage-check.mjs
node tests/install-check.mjs
node tests/offline-check.mjs
node tests/duration-check.mjs /path/to/samples/ja.wav
node tests/worker-check.mjs /path/to/samples/ja.wav /path/to/samples/en.wav
node tests/browser-check.mjs http://127.0.0.1:4173/ /path/to/samples
node tests/ui-check.mjs http://127.0.0.1:4173/ /path/to/samples/ja.wav
```

履歴・容量テストは架空の記録を使います。インストールのテストは案内を模擬し、実際にはインストールしません。音声テストには日本語の `ja.wav` と英語の `en.wav` を各約 7 秒、前後に短い無音を含めて 8 秒以内、16 kHz・モノラル・16 ビット PCM で用意してください。ブラウザテストでは仮想マイクを使用し、画面や字幕を `artifacts/` に出力します。

macOS では次のコマンドで日英の合成音声を作り、同じ音声で Small と Turbo の処理時間と認識結果を比較できます。短い合成音声での結果は、実際の会話での精度や処理速度を保証しません。

```sh
node tests/compare-models.mjs --generate
node tests/compare-models.mjs small turbo
```

## Cloudflare へのデプロイ

公開版は [Cloudflare Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/get-started/) で `dist/` のみを配信します。[静的ファイルの配信は無料](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)です。サーバー側の推論処理やデータベースは使いません。

自分のアカウントに公開する場合は、`wrangler.jsonc` の `name` を公開先の名前に変更してください。同じアカウントに同名の Worker があると、その Worker を更新します。

```sh
npm run build
npx wrangler@4.142.0 login
npx wrangler@4.142.0 deploy --config wrangler.jsonc
```

別のホストを使う場合は、サイトのルートに `dist/` の内容を配置し、`public/_headers` に相当するレスポンスヘッダーを設定してください。マイクを使うには HTTPS または localhost が必要です。

依存ライブラリとモデルの出典・ライセンスは[公開版のライセンス一覧](https://kotonote.availability-calendar.workers.dev/licenses.txt)と、ビルド時に生成する各モデルの `NOTICE.txt` に記載しています。
