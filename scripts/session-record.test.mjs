import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseSessionData,
  buildSideChartSeries,
  buildSessionSheets,
} from '../lib/session-record.ts'

const t = (s) => s

function sessionAOnly() {
  return {
    version: 1,
    sides: {
      A: {
        side: 'A',
        metrics: {
          tiltX: 0.02,
          tiltY: 0.28,
          laser: 12.3,
          pedal: 10,
          angCor: 0.1,
          startH: 100,
          endH: 105,
          heightDiff: 5,
          forceLive: -1.74,
          forceMax: 57.04,
          avgForce: 20.1,
        },
        trend: [
          { label: '13:00:01', tilt_x: 0.01, tilt_y: 0.2, pedal_mm: 9, laser_mm: 12, force_n: -1 },
          { label: '13:00:02', tilt_x: 0.02, tilt_y: 0.28, pedal_mm: 10, laser_mm: 12.3, force_n: -1.74 },
        ],
      },
    },
  }
}

test('parseSessionData round-trips JSON and rejects invalid data', () => {
  const s = sessionAOnly()
  assert.deepEqual(parseSessionData(JSON.stringify(s)), s)
  assert.equal(parseSessionData('{bad json'), undefined)
  assert.equal(parseSessionData({ version: 2 }), undefined)
})

test('builds 本次记录 / 踏板A / 踏板B sheets, B empty when not tested', () => {
  const sheets = buildSessionSheets({
    measureData: [
      { index: 1, timestamp: '13:00:01', side: 'A', key: '起始高度', value: 100, unit: 'mm' },
      { index: 2, timestamp: '13:00:02', side: 'A', key: '实时力值', value: -1.74, unit: 'N' },
    ],
    session: sessionAOnly(),
    chartImages: { A: 'data:image/png;base64,AAAA' },
    t,
  })

  assert.deepEqual(sheets.map((s) => s.name), ['本次记录', '踏板A', '踏板B'])
  assert.equal(sheets[0].rows.length, 3)
  assert.deepEqual(sheets[0].rows[0], ['#', '时间', '侧', '记录项', '值', '单位'])

  assert.equal(sheets[1].chartImage, 'data:image/png;base64,AAAA')
  assert.ok(sheets[1].rows.some((r) => r[0] === '倾角 X (°)' && r[1] === 0.02))
  assert.ok(sheets[1].rows.some((r) => r[0] === '时间' && r[1] === '倾角 X (°)'))
  assert.ok(sheets[1].rows.some((r) => r[0] === '13:00:02'))

  assert.equal(sheets[2].chartImage, undefined)
  assert.deepEqual(sheets[2].rows[0], ['指标', '数值'])
  assert.ok(!sheets[2].rows.some((r) => r[0] === '倾角 X (°)'))
})

test('side chart series has 5 channels with non-angle channels on right axis', () => {
  const series = buildSideChartSeries(sessionAOnly().sides.A.trend, {
    tiltX: '倾角 X (°)',
    tiltY: '倾角 Y (°)',
    pedal: '推杆位置 mm',
    laser: '激光 mm',
    force: '实时力值 N',
  })
  assert.equal(series.length, 5)
  assert.equal(series[0].separateScale, undefined)
  assert.equal(series[1].separateScale, undefined)
  assert.equal(series[2].separateScale, true)
  assert.equal(series[3].separateScale, true)
  assert.equal(series[4].separateScale, true)
})
