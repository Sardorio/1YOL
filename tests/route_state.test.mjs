import test from 'node:test';
import assert from 'node:assert/strict';
import {ROUTE_DRAFT_TTL,reusableDraft,missingRouteSlot} from '../src/route-state.js';

const o={lat:41.1,lon:69.1},d={lat:41.2,lon:69.2},stamp=1700000000;
test('only a single unfinished point selected less than 15 minutes ago can supply the other endpoint',()=>{
  assert.equal(ROUTE_DRAFT_TTL,900);
  for(const route of [{origin:o},{destination:d}]){
    assert.equal(reusableDraft(route,stamp,stamp),true);
    assert.equal(reusableDraft(route,stamp,stamp+899),true);
    assert.equal(reusableDraft(route,stamp,stamp+900),false);
    assert.equal(reusableDraft(route,stamp,stamp+901),false);
    assert.equal(reusableDraft(route,stamp,stamp-1),false);
    for(const invalid of [null,undefined,'1700000000',NaN])assert.equal(reusableDraft(route,invalid,stamp),false);
  }
  assert.equal(reusableDraft({origin:o,destination:d},stamp,stamp),false);
  assert.equal(reusableDraft({},stamp,stamp),false);
});
test('the next requested slot is always the actual missing endpoint',()=>{
  assert.equal(missingRouteSlot({origin:o}),'d');
  assert.equal(missingRouteSlot({destination:d}),'o');
  assert.equal(missingRouteSlot({origin:o,destination:d}),null);
  assert.equal(missingRouteSlot({}),null);
});
