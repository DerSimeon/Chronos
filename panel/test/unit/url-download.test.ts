import { describe, expect, it, vi } from 'vitest'
import { isPublicIp } from '../../server/utils/public-ip'

vi.stubGlobal('createError', (o: { statusCode: number, statusMessage: string, data: { code: string } }) => Object.assign(new Error(o.statusMessage), o))
vi.stubGlobal('isPublicIp', isPublicIp)
const { checkDownloadUrl, openDownload, shownUrl } = await import('../../server/utils/url-download')

describe('checkDownloadUrl', () => {
  it.each([
    ['https://example.com/a.jar', null],
    ['https://8.8.8.8/x', null],
    ['https://[2606:4700:4700::1111]/x', null],
    ['http://example.com/a.jar', 'Only https'],
    ['ftp://example.com/a.jar', 'Only https'],
    ['file:///etc/passwd', 'Only https'],
    ['not a url', 'Not a valid URL'],
    ['https://user:pw@example.com/a', 'user name or password'],
    ['https://127.0.0.1/x', 'private or reserved'],
    ['https://169.254.169.254/latest/meta-data', 'private or reserved'],
    ['https://10.0.0.5:8443/x', 'private or reserved'],
    ['https://[::1]/x', 'private or reserved'],
    ['https://[::ffff:127.0.0.1]/x', 'private or reserved'],
    ['https://0x7f000001/x', 'private or reserved'], // URL parsing turns hex / decimal hosts into dotted IPv4
    ['https://2130706433/x', 'private or reserved']
  ])('%s', (url, refused) => {
    if (refused === null) expect(checkDownloadUrl(url).href).toBeTruthy()
    else expect(() => checkDownloadUrl(url)).toThrow(refused)
  })

  it('shownUrl drops query and fragment (they may carry tokens)', () => {
    expect(shownUrl(new URL('https://example.com/a.jar?token=secret#x'))).toBe('https://example.com/a.jar')
  })

  it('a name that resolves to a private address is refused at connect time', async () => {
    await expect(openDownload('https://localhost/x')).rejects.toThrow(/private or reserved/)
  })
})
