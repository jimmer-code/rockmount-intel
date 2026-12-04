import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BRAZIL_STATE_SHAPES } from './brazil-states.ts';

// IBGE state codes (first two digits of every municipality code) → UF, per IBGE's DTB.
const IBGE_UF: Record<string, string> = {
  '11': 'RO', '12': 'AC', '13': 'AM', '14': 'RR', '15': 'PA', '16': 'AP', '17': 'TO',
  '21': 'MA', '22': 'PI', '23': 'CE', '24': 'RN', '25': 'PB', '26': 'PE', '27': 'AL', '28': 'SE', '29': 'BA',
  '31': 'MG', '32': 'ES', '33': 'RJ', '35': 'SP', '41': 'PR', '42': 'SC', '43': 'RS',
  '50': 'MS', '51': 'MT', '52': 'GO', '53': 'DF',
};

const shape = (uf: string) => {
  const found = BRAZIL_STATE_SHAPES.find(s => s.stateCode === uf);
  assert.ok(found, `missing ${uf}`);
  return found;
};

describe('bundled Brazil state geometry', () => {
  it('has exactly the 27 federative units, each keyed by the UF its IBGE code denotes', () => {
    assert.equal(BRAZIL_STATE_SHAPES.length, 27);
    assert.deepEqual(BRAZIL_STATE_SHAPES.map(s => s.stateCode).sort(), Object.values(IBGE_UF).sort());
    for (const s of BRAZIL_STATE_SHAPES) assert.equal(IBGE_UF[s.ibgePrefix], s.stateCode, `${s.ibgePrefix} labelled ${s.stateCode}`);
    for (const s of BRAZIL_STATE_SHAPES) assert.match(s.d, /^M[\d.,LMZ-]+Z$/);
  });

  it('places states where they are: RR north, RS south, AC west, the Potiguar corner east', () => {
    const ys = BRAZIL_STATE_SHAPES.map(s => s.cy);
    const xs = BRAZIL_STATE_SHAPES.map(s => s.cx);
    assert.equal(shape('RR').cy, Math.min(...ys));
    assert.equal(shape('RS').cy, Math.max(...ys));
    assert.equal(shape('AC').cx, Math.min(...xs));
    assert.ok(['RN', 'PB', 'PE', 'AL'].includes(BRAZIL_STATE_SHAPES.find(s => s.cx === Math.max(...xs))!.stateCode));
    assert.ok(shape('SP').cy > shape('MG').cy - 120 && shape('SP').cx < shape('RJ').cx);
  });

  it('nests the Distrito Federal inside Goiás’s bounding box', () => {
    const [gx, gy, gw, gh] = shape('GO').box;
    const df = shape('DF');
    assert.ok(df.cx > gx && df.cx < gx + gw && df.cy > gy && df.cy < gy + gh);
  });

  it('records real geographic bounds (Brazil spans roughly 74°W–34°W, 34°S–5°N)', () => {
    for (const s of BRAZIL_STATE_SHAPES) {
      const [lon0, lat0, lon1, lat1] = s.lonLat;
      assert.ok(lon0 >= -74.1 && lon1 <= -34 && lat0 >= -33.8 && lat1 <= 5.3, `${s.stateCode} out of Brazil: ${s.lonLat.join(',')}`);
    }
    assert.ok(shape('RS').lonLat[1] < -33);
    assert.ok(shape('RR').lonLat[3] > 5);
  });
});
