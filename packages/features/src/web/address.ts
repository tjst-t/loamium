import { networkInterfaces } from 'node:os'

/**
 * エージェントが取りに行ってよいアドレスか (ADR-0017)。
 *
 * **名前ではなく、名前を引いた先のアドレスで決める。** 名前だけを見ると、外の名前を家の中のアドレスに
 * 向けておくだけで、ルーターの画面や、このサーバー自身に届いてしまう。
 */

/** 外のものではない IPv4 (先頭のアドレス / ビット数)。100.64/10 は Tailscale も使う */
const PRIVATE: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 3],
]

function v4(text: string): number | null {
  const parts = text.split('.')
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return null
  return parts.reduce((sum, part) => sum * 256 + Number(part), 0)
}

const publicV4 = (value: number): boolean => PRIVATE.every(([from, bits]) => {
  const size = 2 ** (32 - bits)
  return Math.floor(value / size) !== Math.floor((v4(from) ?? 0) / size)
})

/** 16 ビットずつ 8 つに開く。読めなければ null */
function v6(text: string): number[] | null {
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text)
  if (tail !== null) {
    const value = v4(tail[2] ?? '')
    return value === null ? null : v6(`${tail[1] ?? ''}${Math.floor(value / 65536).toString(16)}:${(value % 65536).toString(16)}`)
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const [head = [], rest = []] = halves.map((half) => (half === '' ? [] : half.split(':')))
  const gap = 8 - head.length - rest.length
  if (halves.length === 1 ? gap !== 0 : gap < 1) return null
  const words = [...head, ...Array.from({ length: gap }, () => '0'), ...rest]
  return words.every((word) => /^[0-9a-f]{1,4}$/i.test(word)) ? words.map((word) => parseInt(word, 16)) : null
}

/** 外に公開されているアドレスか。**読めないものは「違う」に倒す** */
export function isPublicAddress(address: string): boolean {
  const four = v4(address)
  if (four !== null) return publicV4(four)
  const words = v6(address)
  if (words === null) return false
  const [a = 0, b = 0, , , , , g = 0, h = 0] = words
  // IPv4 を包んだ形 (NAT64) は、中身で決める
  if (a === 0x64 && b === 0xff9b && words.slice(2, 6).every((word) => word === 0)) return publicV4(g * 65536 + h)
  // ふつうに外で使われるのは 2000::/3 だけ。その中でも、IPv4 を包む 2002::/16・2001::/32 と、例示用の 2001:db8::/32 は除く
  return a >= 0x2000 && a <= 0x3fff && a !== 0x2002 && !(a === 0x2001 && (b === 0 || b === 0xdb8))
}

/** このサーバー自身のアドレスか (外のアドレスを直接持っていることがある) */
export function isOwnAddress(address: string): boolean {
  const own = v6(address)?.join()
  return Object.values(networkInterfaces()).some((items) =>
    items?.some((item) => item.address === address || (own !== undefined && v6(item.address)?.join() === own)))
}
