// Entry of the viewer page (view.html#<show id>, step 9.3): a small bundle of its own, none of the editor.

import './viewer.css';
import { createRelayClient } from '../app/relayClient';
import { mountViewer } from './viewer';
import { ViewerModel } from './viewerModel';
import { ViewerSession, parseShowId } from './viewerSession';

const root = document.getElementById('viewer');
if (!root) throw new Error('#viewer missing');

const id = parseShowId(location.hash);
const model = new ViewerModel();
const client = createRelayClient();

mountViewer(root, model, {
  frameUrl: (n) => client.frameUrl(id ?? '', n),
  fileName: (n) => `portulano-${(id ?? 'show').slice(0, 6)}-${n}.png`,
});

if (id === null) {
  model.notFound();
} else {
  void new ViewerSession(client, id, model).start();
}

// Another link in the same tab: start over with it.
window.addEventListener('hashchange', () => location.reload());
