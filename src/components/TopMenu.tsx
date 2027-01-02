/** 顶栏「更多」菜单里的内容 */
import { Bell, BookOpen, Eraser, FileCode2, Fingerprint, Languages, Layers, ScanSearch, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { lang, t } from '../../shared/i18n';
import { api } from '../lib/api';
import { useBrowserSettings } from '../lib/use-browser-settings';
import { useStore } from '../store';
import { GlossaryDialog } from './GlossaryDialog';
import { MoreMenu } from './MoreMenu';
import { NotifyDialog } from './NotifyDialog';
import { updateMenuItems, useUpdateState } from './Update';

const autoCloseHint = () =>
  t(
    '识别到“弹窗关闭”规则中的弹窗即自动关闭；测试目标本身是弹窗时请关闭，或在步骤中单独设置',
    'Popups matching the popup rules are closed automatically. Turn this off when the test target itself is a popup, or set it per step',
  );

/** narrowOnly：顶栏上已经有的项用的类名（窗口窄、顶栏放不下时才在菜单里出现） */
export function TopMenu({ narrowOnly }: { narrowOnly: string }) {
  const store = useStore();
  const { config, update, flush, browser, run, statuses, page } = store;
  const updateState = useUpdateState();
  const { settings, idle, setBrowser } = useBrowserSettings();
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [notifyOpen, setNotifyOpen] = useState(false);
  const hasVisibleMarker = Object.values(statuses).includes('ready');
  const markerNote = config.showMarkers ? (hasVisibleMarker ? t('可见', 'visible') : t('等待就绪', 'waiting until ready')) : undefined;
  const scriptCount = store.view.scripts.length;
  return (
    <>
      <MoreMenu
        sections={[
          {
            title: t('流程', 'Flows'),
            className: page === 'config' ? narrowOnly : undefined,
            items: [
              { icon: <FileCode2 size={14} />, label: t('脚本', 'Scripts'), note: scriptCount ? `${scriptCount}` : undefined, onClick: () => store.openScripts() },
            ],
          },
          {
            title: t('浏览器', 'Browser'),
            items: [
              {
                icon: <Fingerprint size={14} />,
                label: t('反检测', 'Anti-detection'),
                title: t(
                  '模拟真实用户环境，用于测试网站的风控与机器人识别：隐藏自动化痕迹（navigator.webdriver、注入留下的全局变量与元素）、核数 / 内存 / 屏幕 / 显卡按机型报、Canvas / Audio 读数加按账号固定的噪声；流程的点击、输入、滚动按真人的方式发出（会慢一些）。\n只对当前方案生效；浏览器开着时切换会重开浏览器',
                  'Simulates a real user environment for testing site risk control and bot detection: hides automation traces (navigator.webdriver, globals and elements left by injection), reports cores / memory / screen / GPU by device model, and adds per-account fixed noise to Canvas / Audio readings. Flow clicks, typing and scrolling are sent the way a person would (a bit slower).\nApplies to the current scheme only; switching while the browser is open reopens it',
                ),
                toggle: { checked: settings.antiDetect, onChange: (v) => void setBrowser({ antiDetect: v }) },
              },
              {
                icon: <ScanSearch size={14} />,
                label: t('反检测自检', 'Anti-detection self-check'),
                title: t(
                  '在当前浏览器打开本机检测页，按网站常用的手法检查自动化痕迹与身份是否自洽；结果显示在页面上并写入执行日志。会离开当前页面',
                  'Opens a local detection page in the current browser and checks, the way sites commonly do, for automation traces and whether the identity is consistent. Results show on the page and in the run log. Leaves the current page',
                ),
                disabled: !browser.open || !idle,
                onClick: () => void run(() => api().selfCheck()),
              },
              {
                icon: <Eraser size={14} />,
                label: t('清除网站数据…', 'Clear site data…'),
                title: t(
                  '清除当前方案（和账号）的 Cookie、本地存储与缓存。网站页面空白、加载异常时可尝试；登录状态会丢失',
                  'Clears cookies, local storage and cache of the current scheme (and account), in both browsers. Try this if pages are blank or fail to load; login state will be lost',
                ),
                disabled: !idle,
                onClick: () =>
                  confirm(
                    t(
                      '清除当前方案（和账号）的网站数据？\nCookie、本地存储与缓存都会删除，需要重新登录，不可恢复。',
                      "Clear site data of the current scheme (and account)?\nCookies, local storage and cache will be deleted and you'll need to log in again. This can't be undone.",
                    ),
                  ) && void run(() => api().clearBrowserData()),
              },
            ],
          },
          {
            title: t('通知', 'Notifications'),
            items: [
              {
                icon: <Bell size={14} />,
                label: t('手机通知…', 'Phone notifications…'),
                title: t('停止投注时、每隔一段时间，把情况发到你的 Telegram；只在实盘时发', 'Sends updates to your Telegram when betting stops and at intervals; only for real runs'),
                onClick: () => setNotifyOpen(true),
              },
            ],
          },
          {
            title: t('显示', 'Display'),
            items: [
              {
                icon: <Layers size={14} />,
                label: t('标记框显示', 'Show markers'),
                note: markerNote,
                toggle: { checked: config.showMarkers, onChange: (v) => update((d) => void (d.showMarkers = v)) },
              },
              {
                icon: <ShieldCheck size={14} />,
                label: t('遮挡自动关弹窗', 'Auto-close blocking popups'),
                title: autoCloseHint(),
                toggle: { checked: config.popup.autoClose, onChange: (v) => update((d) => void (d.popup.autoClose = v)) },
              },
            ],
          },
          {
            title: t('帮助与关于', 'Help and about'),
            items: [
              {
                icon: <BookOpen size={14} />,
                label: t('术语解释', 'Glossary'),
                title: t('界面、变量、选项和包里用到的词是什么意思，可以搜索', 'What the words in the UI, variables, options and packs mean; searchable'),
                onClick: () => setGlossaryOpen(true),
              },
              ...updateMenuItems(updateState, run),
              {
                icon: <Languages size={14} />,
                // 两种语言都写上，切错了也找得到
                label: '语言 / Language',
                note: lang() === 'en' ? 'English' : '中文',
                title: lang() === 'en' ? '切换到中文' : 'Switch to English',
                onClick: async () => {
                  await flush();
                  if (await run(() => api().setLanguage(lang() === 'en' ? 'zh' : 'en').then(() => true))) location.reload();
                },
              },
            ],
          },
        ]}
      />
      {notifyOpen && <NotifyDialog onClose={() => setNotifyOpen(false)} />}
      {glossaryOpen && <GlossaryDialog onClose={() => setGlossaryOpen(false)} />}
    </>
  );
}
