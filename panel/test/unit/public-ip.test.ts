import { describe, expect, it } from 'vitest'
import { isPublicIp } from '../../server/utils/public-ip'

describe('isPublicIp', () => {
  it.each([
    // public
    ['1.1.1.1', true],
    ['93.184.215.14', true],
    ['172.15.255.255', true],
    ['172.32.0.1', true],
    ['100.63.255.255', true],
    ['2606:4700:4700::1111', true],
    ['2a00:1450:4001:80b::200e', true],
    ['::ffff:8.8.8.8', true],
    ['64:ff9b::808:808', true],
    // this host, private, docker bridge, link-local (cloud metadata), CGNAT, reserved
    ['127.0.0.1', false],
    ['127.255.255.254', false],
    ['0.0.0.0', false],
    ['10.1.2.3', false],
    ['172.16.0.1', false],
    ['172.17.0.1', false],
    ['172.31.255.255', false],
    ['192.168.1.10', false],
    ['169.254.169.254', false],
    ['100.64.0.1', false],
    ['198.18.0.1', false],
    ['192.0.2.1', false],
    ['224.0.0.1', false],
    ['255.255.255.255', false],
    // IPv6 non-global and IPv4 hidden inside IPv6
    ['::1', false],
    ['::', false],
    ['fe80::1', false],
    ['fe80::1%eth0', false],
    ['fd00::1', false],
    ['fc00::1', false],
    ['ff02::1', false],
    ['2001:db8::1', false],
    ['2002:c0a8:101::1', false],
    ['2001:0:4136:e378::1', false],
    ['::ffff:127.0.0.1', false],
    ['::ffff:7f00:1', false],
    ['::ffff:169.254.169.254', false],
    ['64:ff9b::a00:1', false],
    ['::127.0.0.1', false],
    // not an address
    ['localhost', false],
    ['', false],
    ['1.2.3', false],
    ['999.1.1.1', false]
  ])('%s → %s', (ip, expected) => {
    expect(isPublicIp(ip)).toBe(expected)
  })
})
