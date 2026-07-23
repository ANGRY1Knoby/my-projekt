'use strict';

const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const ids = [...html.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
if (duplicates.length) throw new Error(`Повторяющиеся HTML id: ${duplicates.join(', ')}`);
if (!/class="nav-item active" data-view="overview"/.test(html)) throw new Error('Обзор не выбран первым пунктом навигации.');
if (!/class="view active" data-view-panel="overview"/.test(html)) throw new Error('Обзор не является стартовой страницей.');
process.stdout.write(`HTML structure OK: ${ids.length} unique IDs.\n`);
