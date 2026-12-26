// JD2 のローカル API（plugins/getAllPluginRegex）の応答の見本。形は本物の JD2 から何サイトか写したもの（ドメインは一部だけ）。
// 本物は 4,000 サイト以上あるので、数だけは作り物で増やす（少なすぎる一覧は、JD2 の起動の途中とみなして使わない）
const HOSTS = '(?:\\Qbunkr.si\\E|\\Qbunkr.cr\\E|\\Qbunkr.su\\E)';
export const JD_PLUGINS: Record<string, string[]> = {
  'gofile.io': ['', 'https?://(?:www\\.)?gofile\\.io/(?:#download#|\\?c=|d/)([A-Za-z0-9\\-]+)'],
  'bunkr.si': [
    `https?://get\\.${HOSTS}/file/(\\d+)`,
    `https?://(?:www\\.)?${HOSTS}/a/[A-Za-z0-9]+|https?://(\\w+\\.)?${HOSTS}/(?:d|i|v|f)/[^/#\\?"\\']+|https?://c(?:dn)?(\\d+)?\\.${HOSTS}/[^/#\\?"\\']+`,
  ],
  'pixeldrain.com': [
    'https?://(?:www\\.)?(?:\\Qpixeldrain.com\\E|\\Qpixeldra.in\\E)/(?:u/([A-Za-z0-9]{2,})|api/file/([A-Za-z0-9]{2,}))',
    'https?://(?:www\\.)?(?:\\Qpixeldrain.com\\E|\\Qpixeldra.in\\E)/l/([A-Za-z0-9]+)',
  ],
  'mega.nz': [
    '(https?://(?:www\\.)?(?:\\Qmega.nz\\E|\\Qmega.co.nz\\E)/|mega:/*)((embed|file|folder)/([a-zA-Z0-9]+)#([a-zA-Z0-9_-]+))',
  ],
  'novelcool.com': ['https?://(?:\\w+\\.)?(?:\\Qnovelcool.com\\E)((?i)/chapter/([A-Za-z0-9\\-]+)/(\\d+)/?)'],
  'makinamania.net': ['https?://(?:www\\.)?makinamania\\.(?:com|net)/index\\.php\\?topic=\\d+'],
  'mypikpak.com': ['https?://(?:www\\.)?(?:\\Qmypikpak.com\\E)/s/([A-Za-z0-9_\\-]+)(?:/[^\\s\\?#]*+)?+'],
  'broken.example': ['https?://broken\\.example/(?-i)[a-f0-9]+'],
  'http links': ['https?(viajd)?://[^/]+/.*\\.((zip|7z|rar|jpg)(\\?[^\\s]*)?)'],
  ftp: ['ftp://.+'],
  jdlog: ['jdlog://(.+)'],
  ...Object.fromEntries(
    Array.from({ length: 120 }, (_, i) => [`site${i}.example`, [`https?://(?:www\\.)?site${i}\\.example/f/([a-z0-9]+)`]]),
  ),
};
