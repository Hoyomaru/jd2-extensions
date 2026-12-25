# 安全にかかわる不具合の知らせ方

このリポジトリの拡張機能は、個人が作っているツールです。

## 対象の版

直すのは、それぞれの拡張機能の最新の版だけです（[Linkex JD2 Manager](https://github.com/Hoyomaru/jd2-extensions/releases?q=linkex-jd2-manager&expanded=true)・[Gofile JD2 Manager](https://github.com/Hoyomaru/jd2-extensions/releases?q=gofile-jd2-manager&expanded=true)）。古い版を使っているときは、まず最新の版で起きるかを確かめてください。

## 知らせ方

ほかの人に悪用されるおそれがある不具合は、**公開の Issues に書かないでください**。

このリポジトリの「Security」タブ →「Report a vulnerability」から、非公開で知らせてください（[ここから開けます](https://github.com/Hoyomaru/jd2-extensions/security/advisories/new)）。

書いてほしいこと：

- どちらの拡張機能か、その版と、ブラウザの版
- 何が起きるか、どうすれば起きるか
- 思いつく影響（たとえば、ほかのサイトのページから JD2 へ勝手に送れる、ログイン情報やパスワードがページから読める、など）

パスワード・トークン・Cookie などの本物の値は書かないでください。

個人で作っているので、返事や直すまでの日数は約束できませんが、読んだら返事をします。

## 拡張機能が守っていること

- Linkex JD2 Manager の権限：[必要な権限](../apps/linkex-jd2-manager/docs/permissions.md)、ログイン情報の扱い：[アカウントの切り替え](../apps/linkex-jd2-manager/docs/accounts.md)
- Gofile JD2 Manager の権限と保存するもの：[必要な権限](../apps/gofile-jd2-manager/docs/permissions.md)
