import test from 'node:test';
import assert from 'node:assert/strict';
import { sameCity, cityName, applicationStatus, dateOnlyMs, toDateInput, windowsOverlap, campaignStatus, slotsLeft } from '../assets/js/campaignUtils.js';
import { statsNote } from '../assets/js/profileKit.js';
import { TALENT_TYPES, briefFitsTalent, safeUrl } from '../assets/js/talentTypes.js';

test('city matching distinguishes state from city and normalizes detected labels', () => {
  assert.equal(sameCity('Ludhiana, Punjab', 'Kharar, Punjab'), false);
  assert.equal(sameCity('Kharar Tahsil, Punjab', 'Kharar, Punjab'), true);
  assert.equal(sameCity('Sector 17, Chandigarh', 'Chandigarh'), true);
  assert.equal(sameCity('Sector 17, Kharar, Punjab, India', 'kharar, punjab'), true);
  assert.equal(sameCity('Punjab', 'Punjab'), false);
  assert.equal(sameCity('', ''), false);
  assert.equal(sameCity('Rampur, Punjab', 'Rampur, Himachal Pradesh'), false);
  assert.equal(cityName('Kharar, Punjab'), 'Kharar');
});

test('pending applications stop waiting once their campaign is no longer open', () => {
  const future = Date.now() + 86400000 * 10;
  const app = { status: 'PENDING', brief: { endsOn: future, slots: 1, slotsFilled: 0 } };
  assert.equal(applicationStatus(app), 'PENDING');
  assert.equal(applicationStatus({ ...app, brief: { ...app.brief, endsOn: Date.now() - 86400000 } }), 'ENDED');
  assert.equal(applicationStatus({ ...app, brief: { ...app.brief, status: 'CLOSED' } }), 'CLOSED');
  assert.equal(applicationStatus({ ...app, brief: { ...app.brief, slotsFilled: 1 } }), 'AUTO_REJECTED');
  assert.equal(applicationStatus({ ...app, status: 'SELECTED', brief: { endsOn: 1 } }), 'SELECTED');
  assert.equal(app.status, 'PENDING');
});

test('only matching trusted snapshots receive the Instagram synced label', () => {
  const user = { socials: { instagram: 'qa_demo' }, socialStats: { instagramFollowers: '243', instagramSync: { username: 'qa_demo', followers: '243', updatedAt: Date.now() } } };
  assert.match(statsNote(user), /^Instagram synced/);
  assert.match(statsNote({ ...user, socialStats: { ...user.socialStats, instagramFollowers: '999' } }), /^Self-reported/);
  assert.match(statsNote({ ...user, socials: { instagram: 'different' } }), /^Self-reported/);
  assert.match(statsNote({ ...user, socialStats: { ...user.socialStats, avgReelViews: '100' } }), /other figures self-reported/);
  assert.match(statsNote({ socialStats: { instagramFollowers: '243' } }), /^Self-reported/);
});

test('dates, slots, talent eligibility and URL safety', () => {
  assert.equal(toDateInput(dateOnlyMs('2026-12-20')), '2026-12-20');
  assert.equal(windowsOverlap([1, 3], [3, 4]), true);
  assert.equal(windowsOverlap([1, 2], [3, 4]), false);
  assert.equal(slotsLeft({ slots: 1, slotsFilled: 2 }), 0);
  assert.equal(campaignStatus({ slots: 1, slotsFilled: 1 }), 'FILLED');
  for (const type of TALENT_TYPES) {
    assert.equal(briefFitsTalent(type.id, type.id), true);
    assert.equal(briefFitsTalent('ANY', type.id), true);
  }
  assert.equal(briefFitsTalent('DJ', 'INFLUENCER'), false);
  assert.equal(safeUrl('javascript:alert(1)'), '');
  assert.equal(safeUrl('data:text/html,hello'), '');
});
