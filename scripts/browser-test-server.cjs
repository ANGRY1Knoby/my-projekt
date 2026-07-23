'use strict';

const path = require('path');

const root = path.resolve(__dirname, '..');
process.env.PORT = '4192';
process.env.MYTHOS_DATA_DIR = path.join(root, '.test-output', 'browser-data');
process.env.MYTHOS_VOICE_ASSETS = path.join(root, 'release', 'MYTHOS Story Director-portable-win64', 'PortableAI');
require('../server.js');
