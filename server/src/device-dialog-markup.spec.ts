/**
 * Devices dialog markup must escape the device description and location level names (the on-change attribute is evaluated as JS).
 * Pure TypeScript with no DOM: assertions are on the string, decoding entities as an HTML parser would.
 */
import { editDeviceDialogMarkup, generateDevicesDialogMarkup } from '../../editor/src/app/groups/group-devices/device-dialog-markup'

const decode = (s: string) => s
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

const device = (over: any = {}) => ({
  _id: 'dev-1', token: 'tok-1', claimed: false, description: '',
  assignedLocation: { value: [{ level: 'county', value: 'c1' }], showLevels: ['county'] },
  syncLocations: [{ value: [{ level: 'county', value: 'c1' }], showLevels: ['county'] }],
  ...over
})

/** The location-level list as the eval'd on-change script will see it. */
const levelsSeenByOnChange = (markup: string) => {
  const onChange = decode(markup.match(/on-change="([^"]*)"/)[1])
  return JSON.parse(onChange.match(/const locationsLevels = (.*)\n/)[1])
}

describe('device dialog markup', () => {
  it('admit: a normal description and normal levels render unchanged', () => {
    const levels = ['county', 'subcounty', 'school']
    const html = editDeviceDialogMarkup(device({ description: 'Tablet 3 - Kibera' }), levels)
    expect(html).toContain('value="Tablet 3 - Kibera"')
    expect(html).toContain('<td>dev-1</td>')
    expect(html).toContain('<option value="subcounty">subcounty</option>')
    expect(levelsSeenByOnChange(html)).toEqual(levels)
    expect(levelsSeenByOnChange(generateDevicesDialogMarkup(levels))).toEqual(levels)
  })

  it('a description that closes the attribute stays inert text', () => {
    const description = '"><img src=x onerror=alert(1)>'
    const html = editDeviceDialogMarkup(device({ description }), ['county'])
    expect(html).not.toContain('<img')
    expect(html).toContain('value="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"')
  })

  it('a description with quote, backtick and ${} is carried verbatim inside the attribute', () => {
    const description = "x' \" ` ${alert(1)}"
    const html = editDeviceDialogMarkup(device({ description }), ['county'])
    const value = html.match(/<tangy-input name="description" label="Device description" value="([^"]*)"/)[1]
    expect(decode(value)).toBe(description)
  })

  it('a level name cannot break out of the eval\'d on-change script or an attribute', () => {
    const levels = ["county'];alert(1);//", 'x" onclick="alert(2)', '<img src=x onerror=alert(3)>']
    for (const html of [editDeviceDialogMarkup(device(), levels), generateDevicesDialogMarkup(levels)]) {
      expect(levelsSeenByOnChange(html)).toEqual(levels)
      expect(html).not.toContain('onclick="alert(2)')
      expect(html).not.toContain('<img')
    }
  })

  it('device id and token are escaped as text', () => {
    const html = editDeviceDialogMarkup(device({ _id: '<b>id</b>', token: '<script>t</script>' }), ['county'])
    expect(html).not.toContain('<b>id</b>')
    expect(html).not.toContain('<script>')
  })
})
