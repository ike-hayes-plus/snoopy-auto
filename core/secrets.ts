/**
 * 方案里的密码加密保存：密码类变量的值（含各账号覆盖的值）与代理密码，写盘前用 AES-256-GCM 加密，读出时解密；
 * 界面、运行与导出拿到的都是明文。
 *
 * 密钥是数据目录下的 secret.key（首次使用时随机生成，仅本人可读）。它防的是方案文件、备份被单独看到或传出去时泄露密码；
 * 拿到整个数据目录的人仍能解密。没用系统钥匙串：应用没有 Apple 证书，每次更新后签名都变，macOS 会反复要求输入登录密码授权。
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppConfig } from '../shared/types';
import { t } from '../shared/i18n';

const KEY_FILE = 'secret.key';
const PREFIX = 'enc:';

export class SecretBox {
  private constructor(private readonly key: Buffer) {}

  /** 读取数据目录的密钥，没有则生成 */
  static async open(dataDir: string): Promise<SecretBox> {
    const file = join(dataDir, KEY_FILE);
    try {
      const key = Buffer.from((await readFile(file, 'utf8')).trim(), 'base64');
      if (key.length !== 32) throw new Error(t(`密钥文件 ${file} 已损坏`, `Key file ${file} is corrupted`));
      return new SecretBox(key);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    const key = randomBytes(32);
    await mkdir(dataDir, { recursive: true });
    // wx：并发首次启动时不互相覆盖
    await writeFile(file, key.toString('base64'), { mode: 0o600, flag: 'wx' }).catch(async (e: NodeJS.ErrnoException) => {
      if (e.code !== 'EEXIST') throw e;
    });
    return SecretBox.open(dataDir);
  }

  seal(text: string): string {
    if (!text) return text;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }

  /** 没加密的值（手工改的文件）原样返回 */
  reveal(text: string): string {
    if (!text.startsWith(PREFIX)) return text;
    try {
      const raw = Buffer.from(text.slice(PREFIX.length), 'base64');
      const decipher = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      throw new Error(t(`密码无法解密：数据目录里的 ${KEY_FILE} 不是加密这份方案时用的密钥`, `Can't decrypt secret: ${KEY_FILE} in the data folder is not the key this scheme was encrypted with`));
    }
  }
}

/** 对方案里的每个密码做同一变换（加密 / 解密 / 清空）；与导出时去掉的密码范围一致 */
export function mapSecrets(config: AppConfig, fn: (value: string) => string): AppConfig {
  const secret = new Set(config.variables.filter((v) => v.kind === 'secret').map((v) => v.id));
  const map = (value: string) => (value ? fn(value) : value);
  return {
    ...config,
    variables: config.variables.map((v) => (secret.has(v.id) ? { ...v, value: map(v.value) } : v)),
    accounts: config.accounts.map((a) => ({ ...a, values: Object.fromEntries(Object.entries(a.values).map(([k, v]) => [k, secret.has(k) ? map(v) : v])) })),
    browser: {
      ...config.browser,
      network: { ...config.browser.network, proxies: config.browser.network.proxies.map((p) => ({ ...p, password: map(p.password) })) },
    },
  };
}
