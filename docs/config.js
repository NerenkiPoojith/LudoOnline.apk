/* Settings you may want to change. */
window.LUDO_CONFIG = {
  // Free public relays used to pass game moves between phones (tried in order).
  // The room creator uses the first one that answers; joiners look for the room on each.
  brokers: [
    { url: 'wss://broker.hivemq.com:8884/mqtt', v: 5 },
    { url: 'wss://broker.emqx.io:8084/mqtt', v: 5 }
  ],
  // Namespace for this app's messages on the relay.
  topicPrefix: 'ludoonline-k7x2/v2',   // bump when the rules or room format change
  // Voice chat: STUN lets phones find a direct route to each other.
  // Some mobile networks block direct routes; adding a TURN server here fixes that, e.g.
  // { urls: 'turn:your-turn-host:3478', username: 'user', credential: 'pass' }
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ]
};

// Public address of the website version, e.g. 'https://yourname.github.io/ludo-online/'.
// The app puts it in invite messages so friends without the app can join from a browser.
window.LUDO_CONFIG.webUrl = 'https://nerenkipoojith.github.io/LudoOnline.apk/';
