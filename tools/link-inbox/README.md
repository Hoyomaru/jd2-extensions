# リンクの受け口（link-inbox）

iPhone などで見つけた、Linkex や JD2 の対応サイト（Gofile など）のリンクを、共有ボタンから PC に送るための小さなプログラムです。届いたリンクは、2 つの拡張機能が 1 分ごとに取りに来ます。

- Linkex のリンク：Linkex JD2 Manager のキューに入ります（設定「追加したら、すぐ開始する」がオンなら、そのまま始まります）
- そのほかのリンク：JD2 Link Manager が、JD2 の対応サイトのものかを見分けて、ページを開かずに JD2 へ送ります（Gofile のほかのサイトは 0.18.0 から）。対応していないリンクは、画面にそう出ます

```
iPhone ──(Tailscale)──▶ 受け口（この PC）◀──(1 分ごと)── Edge の拡張機能 ──▶ JD2
```

Edge を閉じている間に届いたリンクは受け口に残り、Edge を開くと入ります。PC の電源が切れている・スリープしている間は送れません。

## 必要なもの

- Windows 11 と、[Python](https://www.python.org/) 3.10 以上（標準ライブラリだけを使います）
- [Tailscale](https://tailscale.com/)。PC と iPhone の両方に入れて、同じアカウントでログインしておきます
- Linkex JD2 Manager 2.17.0 以上・JD2 Link Manager 0.17.0 以上（使うほうだけでかまいません）

## 入れ方

1. このフォルダを置いた場所で、次を動かします（`-Dest` は入れる先。管理者の権限は要りません）

   ```
   pwsh -ExecutionPolicy Bypass -File tools\link-inbox\install.ps1 -Dest E:\Apps\link-inbox
   ```

2. 拡張機能の設定の「受け口の接続先」に `http://127.0.0.1:8750` を入れ、「つながるか確かめる」を押します。Linkex JD2 Manager は、そのあと「保存」も押します
3. iPhone の Safari で、手順 1 の最後に出たアドレスを開きます。リンクを貼って送れるほか、届いたリンクの結果も見られます
4. 同じ画面の下にある「iPhone のショートカットの作り方」のとおりに作ると、共有ボタンから送れます

更新するときは手順 1 をもう一度動かします。外すときは、同じコマンドに `-Remove` を付けます。

## だれが送れるか

- 待ち受けるのは PC の中（`127.0.0.1`）だけです。ほかの端末からは `tailscale serve` を通して届きます。インターネットには公開しません（`tailscale funnel` は使いません）
- 受けるのは、PC と同じ Tailscale のアカウントの端末からだけです。Tailscale が付けるログイン名で確かめます
- ほかの端末からできるのは、リンクを送ることと、結果を見ることだけです
- 専用のヘッダー（`X-Link-Inbox`）が無い頼みと、よそのサイトのページからの頼みは断ります
- リンクの形をしたものだけを拾います。ほかの文字は残しません

## 困ったとき

| 様子 | 確かめること |
| --- | --- |
| iPhone で開けない | PC と iPhone の両方で Tailscale がつながっているか。iPhone では、ほかの VPN と同時には使えません。アドレスは `http://` から `….ts.net:8750/` まで全部入れます（短い名前や IP アドレスでは開けません） |
| 「PC の Edge が開いたときに入ります」と出る | Edge が開いているか、拡張機能の設定に接続先を入れたか |
| 「入りませんでした」と出る | 5 回試して足せなかったものです。出ている理由を直してから、送り直してください |
| 動いていない | 入れた先の `error.log`。タスク マネージャーでは `pythonw.exe` です |

## 開発する人へ

`inbox.py` が本体、`page.html` が iPhone で開く画面です。拡張機能の側は `packages/jd2-common/src/inbox.ts` と、それぞれの `src/background/inbox.ts` にあります。

```
cd tools/link-inbox
python -m unittest
```

| 口 | だれが使うか | 内容 |
| --- | --- | --- |
| `GET /`・`GET /status`・`POST /add` | iPhone など | 画面・待っているリンクと最近の結果・リンクを送る（JSON でもただの文字でもよい） |
| `GET /items?app=linkex`・`POST /done`・`GET /ping` | 拡張機能（この PC の中だけ） | 自分の分を取る・足せたかを返す・動いているか |

`/items` で渡しただけでは消しません。`/done` で足せたと返ってくるか、5 回失敗するまで残します。
