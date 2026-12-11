/**
 * 自动更新里与 Electron 无关的部分：解析发版的版本信息文件、比较版本、校验下载、Mac 上替换应用的脚本。
 *
 * 版本信息文件由 electron-builder 发版时生成（latest-mac.yml / latest.yml），和安装包一起放在 GitHub Release 上：
 *   version: 0.2.2
 *   files:
 *     - url: <产品名>-mac-arm64.zip
 *       sha512: <base64>
 *       size: 123
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import { load } from 'js-yaml';
import { z } from 'zod';
import { t } from '../shared/i18n';

const run = promisify(execFile);

const FeedSchema = z.object({
  version: z.coerce.string().regex(/^\d+\.\d+\.\d+/, { error: () => t('版本号格式不对', 'Invalid version number') }),
  files: z.array(z.object({ url: z.string().min(1), sha512: z.string().min(1), size: z.number().optional() })).default([]),
  releaseDate: z.coerce.string().optional(),
});
export type Feed = z.infer<typeof FeedSchema>;
export type FeedFile = Feed['files'][number];

export function parseFeed(text: string): Feed {
  const r = FeedSchema.safeParse(load(text));
  if (!r.success) throw new Error(t(`版本信息文件格式不对：${z.prettifyError(r.error)}`, `Invalid version info file: ${z.prettifyError(r.error)}`));
  return r.data;
}

/** a 比 b 新（只比 主.次.修订，忽略预发布后缀） */
export function isNewer(a: string, b: string): boolean {
  const parts = (v: string) => v.split(/[-+]/)[0]!.split('.').map((x) => Number(x) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** Mac：本机芯片对应的 zip（dmg 只给第一次安装用） */
export function macZip(feed: Feed, arch: string): FeedFile {
  const f = feed.files.find((x) => x.url.endsWith(`-mac-${arch}.zip`));
  if (!f) throw new Error(t(`新版本里没有 ${arch} 芯片的更新包`, `The new version has no update for ${arch}`));
  return f;
}

export async function sha512(file: string): Promise<string> {
  const h = createHash('sha512');
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('base64');
}

/**
 * Mac：解压更新包并检查：签名完整（临时签名也能校验出文件被改过或没解压全）、版本号就是要装的版本。
 * 返回解压出的 .app 路径。
 */
export async function unpackMacApp(zip: string, dir: string, version: string): Promise<string> {
  await run('/usr/bin/ditto', ['-x', '-k', zip, dir]);
  const name = (await readdir(dir)).find((f) => f.endsWith('.app'));
  if (!name) throw new Error(t('更新包里没有找到应用', 'No app found in the update'));
  const app = `${dir}/${name}`;
  const { stdout } = await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', `${app}/Contents/Info.plist`]).catch(() => {
    throw new Error(t('更新包里没有找到应用', 'No app found in the update'));
  });
  if (stdout.trim() !== version) throw new Error(t(`更新包的版本是 ${stdout.trim()}，不是 ${version}`, `The update is version ${stdout.trim()}, not ${version}`));
  await run('/usr/bin/codesign', ['--verify', '--deep', app]).catch((e: Error) => {
    throw new Error(
      t(
        `更新包的签名校验失败：${e.message.split('\n').slice(-2).join(' ').trim()}`,
        `The update's signature check failed: ${e.message.split('\n').slice(-2).join(' ').trim()}`,
      ),
    );
  });
  return app;
}

/**
 * Mac：应用退出后替换 .app 的脚本。参数：要等它退出的进程号、当前应用、新应用、是否重新打开（1 / 0）。
 * 先把旧应用改名留着，新应用换上去后再删旧的；换失败就把旧的改回去，应用不会因为更新失败而消失。
 * 应用自己下载的文件不带“来自互联网”的隔离标记，换上去后打开不会再弹“无法验证开发者”。
 */
export const MAC_INSTALL_SCRIPT = `#!/bin/sh
pid="$1"; old="$2"; new="$3"; relaunch="$4"
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i + 1))
  [ "$i" -gt 600 ] && exit 1
  sleep 0.2
done
bak="$old.old-$$"
if mv "$old" "$bak"; then
  if mv "$new" "$old"; then
    rm -rf "$bak"
  else
    mv "$bak" "$old"
  fi
fi
xattr -dr com.apple.quarantine "$old" 2>/dev/null
[ "$relaunch" = 1 ] && open "$old"
exit 0
`;

/** Mac：当前运行的应用（…/<产品名>.app）；不在可替换的位置时说明原因 */
export function macBundleOf(execPath: string): string {
  const m = /^(.*?\.app)\/Contents\/MacOS\//.exec(execPath);
  if (!m) throw new Error(t('找不到应用所在的位置', "Can't find where the app is located"));
  const app = m[1]!;
  if (app.includes('/AppTranslocation/') || app.startsWith('/Volumes/'))
    throw new Error(
      t(
        '应用没有放在「应用程序」文件夹里（还在安装包里或下载目录直接打开）：请把它拖到「应用程序」文件夹后再打开',
        "The app isn't in the Applications folder (it's running from the disk image or the Downloads folder): drag it to the Applications folder and open it again",
      ),
    );
  return app;
}
