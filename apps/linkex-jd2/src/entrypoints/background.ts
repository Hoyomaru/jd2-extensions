// Service Worker の入り口。イベントの登録と処理は src/background/ にある
import { defineBackground } from 'wxt/utils/define-background';
import { startBackground } from '../background/index';

export default defineBackground({ type: 'module', main: startBackground });
