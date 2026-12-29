// Preloaded into the server under test (--import) so that a test can move its clock forward.
let offset = 0;
const real = Date.now.bind(Date);
Date.now = () => real() + offset;
process.on('message', (m) => {
  offset += m.advance;
  process.send('advanced');
});
process.channel?.unref();
