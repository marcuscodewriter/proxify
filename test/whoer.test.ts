import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { dechunk, describePage, parseWhoer } from '../src/main/whoer.ts'

// Trimmed from whoer.to's real visitor report.
const page = (listed: string): string => `
<tr> <td align="left" width="130px" class="lwhite"><strong>IPv4 address</strong></td> <td colspan="3" class="rwhite"><div id="remote_addr4" class="ipadotted">204.89.181.5</div></td> </tr>
<tr> <td class="lgrey"><strong>Country</strong></td> <td colspan="3" class="rgrey"> <img src="/images/blank.gif" class="flag flag-us" alt="Flag us"/><span class="ipadotted"> United States </span>(US) </td> </tr>
<tr> <td class="lwhite">Region</td> <td colspan="3" class="rwhite"> District of Columbia </td> </tr>
<tr> <td class="lgrey">City</td> <td colspan="3" class="rgrey"> Washington </td> </tr>
<tr> <td style="padding-left: 20px;" align="left" class="lgrey"><abbr title="Internet Service Provider">ISP</abbr></td> <td colspan="3" class="rgrey">AT&amp;T Services, Inc.</td> </tr>
<tr> <td align="left" class="lgrey"><abbr title="Blackhole list entry at spamhaus.org"><strong>Black listed</strong></abbr></td> <td colspan="3" class="rgrey">${listed}</td> </tr>`

describe('whoer.to report', () => {
  test('reads a clean residential IP, keeping the Spamhaus note', () => {
    const r = parseWhoer(
      page(
        `<span><a ref="nofollow" id="blacklist" target="_blank" href="https://www.spamhaus.org/query/ip/204.89.181.5">No</a></span> (<abbr title='IP ranges which should not be delivering unauthenticated SMTP email.'>unauthenticated SMTP</abbr>)`
      )
    )
    assert.deepEqual(r, {
      ip: '204.89.181.5',
      country: 'US',
      city: 'Washington',
      isp: 'AT&T Services, Inc.',
      blacklisted: false,
      blacklistNote: 'unauthenticated SMTP'
    })
  })

  test('reads a blacklisted IP', () => {
    const r = parseWhoer(page(`<span><a id="blacklist" href="#">Yes</a></span> (<abbr title="x">exploited host</abbr>)`))
    assert.equal(r?.blacklisted, true)
    assert.equal(r?.blacklistNote, 'exploited host')
  })

  test('returns null for anything that is not a report, e.g. a bot challenge', () => {
    assert.equal(parseWhoer('<html><title>Just a moment...</title></html>'), null)
  })

  test('reads the /check?host= lookup page, which labels its rows slightly differently', () => {
    const lookup = page('<span><a id="blacklist" href="#">Yes</a></span> (<abbr title="x">exploited host</abbr>)')
      .replace('id="remote_addr4"', 'id="remote_addr"')
      .replace('<strong>Black listed</strong>', '<strong>Black listed IP</strong>')
    const r = parseWhoer(lookup)
    assert.equal(r?.ip, '204.89.181.5')
    assert.equal(r?.city, 'Washington')
    assert.equal(r?.blacklisted, true)
    assert.equal(r?.blacklistNote, 'exploited host')
  })

  test('describes a page that is not a report', () => {
    assert.equal(describePage('<html><head><title>Just a moment...</title></head></html>'), '"Just a moment..."')
    assert.equal(describePage(''), 'an empty page')
    assert.equal(describePage('<html><body>cut off'), '19 characters without a report')
  })
})

describe('chunked bodies', () => {
  test('counts chunk sizes in bytes, so text after a multi-byte character survives', () => {
    // whoer.to's Hostname row contains "→" (3 bytes in UTF-8) before the blacklist row.
    const parts = ['host → 1.2.3.4 ', 'Black listed: No']
    const wire = Buffer.concat([...parts.flatMap((p) => [Buffer.from(`${Buffer.byteLength(p).toString(16)}\r\n`), Buffer.from(p), Buffer.from('\r\n')]), Buffer.from('0\r\n\r\n')])
    assert.equal(dechunk(wire).toString('utf8'), parts.join(''))
  })
})
