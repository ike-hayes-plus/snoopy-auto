/**
 * 浮层：一个透明的视图，盖在主窗口最上面，放菜单和弹窗。内嵌页面是原生视图，总画在界面之上，
 * 界面里的菜单、弹窗会被它挡住；放进这一层就能盖住它的一部分，页面照常显示。
 * 里面是空白页，内容由界面用 portal 画进去（src/components/Layer.tsx）。没有菜单、弹窗时整层不显示，不挡点击。
 */
import { WebContentsView, type BrowserWindow, type WebContents, type WebContentsViewConstructorOptions } from 'electron';

export class Layer {
  private view: WebContentsView | null = null;

  constructor(private readonly win: BrowserWindow) {
    win.on('resize', () => this.fit());
  }

  /** 界面打开浮层窗口时调用（界面重新载入后会再开一次，换掉旧的） */
  open(options: WebContentsViewConstructorOptions): WebContents {
    this.dispose();
    const view = new WebContentsView(options);
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('will-navigate', (e) => e.preventDefault());
    this.win.contentView.addChildView(view);
    this.view = view;
    this.fit();
    return view.webContents;
  }

  /** 焦点跟着走：按键要送到看得见的那一层 */
  setVisible(visible: boolean): void {
    if (!this.view || this.view.getVisible() === visible) return;
    this.view.setVisible(visible);
    if (this.win.isFocused()) (visible ? this.view : this.win).webContents.focus();
  }

  private fit(): void {
    const [width = 0, height = 0] = this.win.getContentSize();
    this.view?.setBounds({ x: 0, y: 0, width, height });
  }

  private dispose(): void {
    if (!this.view) return;
    this.win.contentView.removeChildView(this.view);
    this.view.webContents.close();
    this.view = null;
  }
}
