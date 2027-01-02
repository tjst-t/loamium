# Loamium を自分の機械で動かす

サーバー 1 つで、画面も API も同じポートから出ます。ノートは指定したフォルダ (vault) の Markdown ファイルのままです。

> **ログインの仕組みはありません。** 開ける人は誰でもノートを読み書きできます。
> 既定では動かした機械の中からしか開けません。ほかの端末から使うときは「ほかの端末から開く」を先に読んでください。

## デスクトップアプリで使う

1 台の PC で使うだけなら、これがいちばん手軽です。GitHub の Release にある `loamium-desktop-…` を取ってきて開き、ノートのフォルダを選びます。サーバーも画面も中に入っていて、ブラウザも要りません。

- **Windows**: `.exe` はインストーラ、`.zip` は展開して `Loamium.exe` を開くだけ。署名していないので、初めて開くときに「Windows によって PC が保護されました」と出ます。「詳細情報 → 実行」で開けます
- **Linux**: `.AppImage` に実行の許可を付けて (`chmod +x`) 開く

フォルダは、左上の「Loamium」を押して出る「別のフォルダを開く…」で替えられます。サーバーはアプリを閉じると終わるので、**閉じている間は、自動の同期もエージェントの定期実行も動きません。** ほかの端末からも開けません。どちらかが要るなら、下の方法で動かしたままにします。

CLI で触るときは、`LOAMIUM_URL=http://127.0.0.1:57312` を付けます (ほかが使っていたときは別のポートになる。左上のメニューの「ログを開く」の `listening on` に出る)。

拡大・全画面・ログも左上のメニューにあります。窓は、上の帯の何も無い所をつかんで動かします。

自分で作るときは `npm ci && make desktop` で `dist/desktop/` にできます。

## Docker で動かす

```sh
git clone https://github.com/tjst-t/loamium.git && cd loamium
mkdir -p vault            # 先に作る (作らないと root のものになり、書き込めない)
docker compose up -d      # → http://localhost:3000
```

設定は、同じフォルダの `.env` に書くか、コマンドの前に付けます。

| 変数 | 既定 | 意味 |
|---|---|---|
| `LOAMIUM_VAULT` | `./vault` | ノートのフォルダ |
| `LOAMIUM_UID` / `LOAMIUM_GID` | `1000` | ノートの持ち主の番号 (`id -u` / `id -g`)。違うと書き込めない |
| `LOAMIUM_PORT` | `3000` | 開くポート |
| `LOAMIUM_MODE` | `full` | `read-only` で書き込みなし、`append-only` で追記だけ |
| `LOAMIUM_ALLOWED_HOSTS` | なし | 開いてよい名前。「ほかの端末から開く」を参照 |
| `TZ` | `Asia/Tokyo` | 「今日」の区切り |
| `WITH_CHROMIUM` | なし | `1` にすると、PDF の書き出しに使う Chromium も入れる (その分イメージが大きくなる。変えたら `docker compose up -d --build`) |

```sh
git pull && docker compose up -d --build                   # 更新
docker compose logs -f                                     # ログ
docker compose exec loamium loamium search "監査ログ"      # CLI
```

自分の git リポジトリとの同期に SSH の鍵を使うなら、鍵をコンテナに渡す設定が別に要ります。画面の「設定 → 同期」でトークンを入れる方法なら、追加の設定は要りません。

## Docker を使わずに動かす

GitHub の Release にある `loamium-vX.Y.Z-linux-x64.tar.gz` (ARM は `arm64`) を展開します。Node も bun も要りません。

```sh
LOAMIUM_VAULT=$HOME/notes TZ=Asia/Tokyo ./loamium-server     # → http://localhost:3000
```

Release が無いときや手を入れたときは、Node 22 と [bun](https://bun.sh) を入れて `npm ci && make build` とすると、同じものが `dist/` にできます。**`ui/` は `loamium-server` の隣に置いたままにします** (別の場所に置くなら `LOAMIUM_UI_DIST` で指定)。

| 変数 | 既定 | 意味 |
|---|---|---|
| `LOAMIUM_VAULT` | `./dev-vault` | ノートのフォルダ |
| `PORT` | `3000` | 開くポート |
| `LOAMIUM_HOST` | `127.0.0.1` | 受け付けるアドレス。`0.0.0.0` でほかの端末からも |
| `LOAMIUM_MODE` | `full` | 上の表と同じ |
| `LOAMIUM_ALLOWED_HOSTS` | なし | 開いてよい名前。「ほかの端末から開く」を参照 |
| `LOAMIUM_UI_DIST` | 実行ファイルの隣の `ui/` | 画面のファイルの場所。無ければ API だけが動く |
| `LOAMIUM_CHROME` | 自動で探す | PDF の書き出しに使う Chrome / Chromium |

起動したままにするなら、systemd の例:

```ini
# ~/.config/systemd/user/loamium.service
[Service]
Environment=LOAMIUM_VAULT=%h/notes TZ=Asia/Tokyo
ExecStart=%h/loamium/loamium-server
Restart=on-failure

[Install]
WantedBy=default.target
```

```sh
systemctl --user enable --now loamium
```

## ほかの端末から開く

**認証を前に置ける方法を選んでください。** ポートをそのままインターネットに開けてはいけません。

- **Tailscale** (自分の端末だけで使うなら手軽): `tailscale serve 3000`。自分の tailnet の端末だけが https で開ける
- **Cloudflare Tunnel + Access**: 名前付きの Tunnel を `http://localhost:3000` に向け、Access でログインできる人を絞る。Access を付けずに公開しない
- **Caddy などのリバースプロキシ**: `reverse_proxy localhost:3000` に、`basic_auth` などの認証を必ず付ける

**名前で開くときは `LOAMIUM_ALLOWED_HOSTS` にその名前を書きます。** 書かないと「という名前で開くことは許されていません」と出ます。`localhost`・IP アドレス・サーバーの機械の名前 (と `名前.local`) は、書かなくても開けます。

```sh
LOAMIUM_ALLOWED_HOSTS=notes.example.com          # カンマで区切って並べられる
LOAMIUM_ALLOWED_HOSTS=.your-tailnet.ts.net       # 先頭に . を付けると、その下の名前を全部
```

ブラウザで開いたほかのサイトが、手元のノートを読み書きするのを防ぐためです。`all` にすると名前を確かめなくなるので、勧めません。

信頼できる LAN の中だけで使うなら、`docker-compose.yml` の `127.0.0.1:` を消すか、`LOAMIUM_HOST=0.0.0.0` にします。ただし http のままだと、ホーム画面に入れたときのオフラインの案内など、https が要る機能は動きません。

## 動いているかを確かめる

```sh
curl http://localhost:3000/api/health     # {"ok":true,"version":"v1.2.3",...}
```

画面の左上、名前の隣に出る版は画面のもの、`version` はサーバーのものです。ふつうは同じになります。

## リリースする (開発者向け)

`vX.Y.Z` のタグを push すると、GitHub Actions が tar.gz (`release-web.yml`) と、GHCR の Docker イメージ (`docker-publish.yml`)、デスクトップ版 (`desktop.yml`) を作ります。版はタグの名前から入るので、`package.json` は書き換えません。
