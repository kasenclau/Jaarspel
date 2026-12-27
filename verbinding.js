/* Verbinding tussen het bord (groot scherm) en de telefoons, via Firebase.
   Nodig in de pagina, in deze volgorde:
   <script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js"></script>
   <script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js"></script>
   <script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-database-compat.js"></script>
   <script src="config.js"></script>
   <script src="verbinding.js"></script>

   BORD      const k = await Kamer.maak({max:30, opSpelers:lijst=>{}, opBericht:(speler,soort,waarde)=>{}});
             k.code, k.link            spelcode en link voor de telefoons
             k.toon(obj)               zet dit op alle telefoons
             k.toonAan(id, obj|null)   zet dit op een telefoon (gaat voor op toon; null wist het)
             k.verwijder(id)           haal een speler weg
             k.stop()                  sluit de kamer
             lijst = [{id, naam, info, online}] op volgorde van binnenkomst, nooit langer dan max
   TELEFOON  const t = await Kamer.doeMee(code, {naam, info, opScherm:obj=>{}, opEinde:()=>{}});
             t.id, t.stuur(soort, waarde), t.wijzig({naam, info})
   Overal    Kamer.codeUitLink()       code uit ?k=ABCDE, of ''
             Kamer.opVerbinding(ok=>{})  true als er verbinding is
   Berichten zijn invoer van anderen: controleer ze op het bord en zet namen met textContent. */
window.Kamer = (() => {
  const TEKENS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', SLEUTEL = 'jaarspel-kamer';
  let klaar;
  const fout = t => { throw new Error(t); };
  const start = () => klaar || (klaar = (async () => {
    const c = window.FIREBASE_CONFIG;
    if (!c || !c.databaseURL || JSON.stringify(c).includes('PLAK_HIER')) fout('Vul eerst config.js in met je instellingen uit Firebase. Let op dat databaseURL erbij staat.');
    firebase.initializeApp(c);
    const db = firebase.database();
    if (window.FIREBASE_TEST) window.FIREBASE_TEST(db);
    const u = (await firebase.auth().signInAnonymously()).user;
    return { db, id: u.uid, nu: firebase.database.ServerValue.TIMESTAMP };
  })().catch(e => { klaar = null; throw e; }));
  const code = () => [...crypto.getRandomValues(new Uint8Array(5))].map(n => TEKENS[n % 32]).join('');
  const lees = s => { try { return JSON.parse(s); } catch (e) { return null; } };
  const bewaard = { get() { try { return localStorage.getItem(SLEUTEL); } catch (e) { return null; } }, set(v) { try { v ? localStorage.setItem(SLEUTEL, v) : localStorage.removeItem(SLEUTEL); } catch (e) {} } };

  async function maak({ max = 30, opSpelers = () => {}, opBericht = () => {} } = {}) {
    const { db, id, nu } = await start();
    let c = bewaard.get(), ref;
    // Na verversen van het bord gaat dezelfde kamer verder.
    if (c) { const k = await db.ref('kamers/' + c + '/host').get(); if (k.val() !== id) c = null; }
    for (let i = 0; !c && i < 6; i++) {
      const p = code();
      try { await db.ref('kamers/' + p).set({ host: id, start: nu }); c = p; } catch (e) { if (i === 5) throw e; }
    }
    bewaard.set(c); ref = db.ref('kamers/' + c);
    let lijst = [];
    const gezien = {};
    ref.child('spelers').on('value', s => {
      const v = s.val() || {};
      const alle = Object.keys(v).filter(i => v[i].naam).map(i => ({ id: i, naam: v[i].naam, info: lees(v[i].info), online: !!v[i].online, sinds: v[i].sinds || 0 }))
        .sort((a, b) => a.sinds - b.sinds || (a.id < b.id ? -1 : 1));
      lijst = alle.slice(0, max);
      alle.slice(max).forEach(p => ref.child('spelers/' + p.id).remove());
      opSpelers(lijst);
    });
    const bericht = s => {
      const v = s.val(), p = lijst.find(q => q.id === s.key);
      if (!v || !p || gezien[s.key] === v.nr) return;
      gezien[s.key] = v.nr; opBericht(p, v.soort, lees(v.waarde));
    };
    // Oude berichten van voor het verversen tellen niet opnieuw mee.
    const oud = (await ref.child('berichten').get()).val() || {};
    for (const i in oud) gezien[i] = oud[i].nr;
    ref.child('berichten').on('child_added', bericht);
    ref.child('berichten').on('child_changed', bericht);
    return {
      code: c, link: location.origin + location.pathname + '?k=' + c,
      toon: o => ref.child('scherm/alle').set(JSON.stringify(o)),
      toonAan: (i, o) => ref.child('scherm/' + i).set(o === null ? null : JSON.stringify(o)),
      verwijder: i => ref.update({ ['spelers/' + i]: null, ['berichten/' + i]: null, ['scherm/' + i]: null }),
      stop() { ref.child('spelers').off(); ref.child('berichten').off(); bewaard.set(null); return ref.remove(); }
    };
  }

  async function doeMee(invoer, { naam, info = null, opScherm = () => {}, opEinde = () => {} } = {}) {
    const c = String(invoer || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    naam = String(naam || '').trim().slice(0, 12);
    if (!/^[A-HJ-NP-Z2-9]{5}$/.test(c)) fout('Een spelcode heeft 5 tekens.');
    if (!naam) fout('Vul je naam in.');
    const { db, id, nu } = await start(), ref = db.ref('kamers/' + c), ik = ref.child('spelers/' + id);
    const h = await ref.child('host').get();
    if (!h.exists()) fout('Dit spel bestaat niet. Klopt de code?');
    if (h.val() === id) fout('Dit apparaat is al het bord. Doe mee op een ander apparaat.');
    const was = (await ik.get()).val();
    await ik.set({ naam, info: JSON.stringify(info), online: true, sinds: was && was.sinds || nu });
    let weg = false, alle = null, eigen = null;
    const ververs = () => { const o = eigen || alle; if (o && !weg) opScherm(o); };
    const luister = [];
    const op = (r, f) => { r.on('value', f); luister.push(() => r.off('value', f)); };
    const einde = () => { if (weg) return; weg = true; luister.forEach(f => f()); ik.child('online').onDisconnect().cancel(); opEinde(); };
    op(ik.child('naam'), s => { if (!s.exists()) einde(); });
    op(db.ref('.info/connected'), async s => {
      if (!s.val() || weg) return;
      try { await ik.child('online').onDisconnect().set(false); if (!weg) await ik.child('online').set(true); } catch (e) {}
    });
    op(ref.child('scherm/alle'), s => { alle = lees(s.val()); ververs(); });
    op(ref.child('scherm/' + id), s => { eigen = lees(s.val()); ververs(); });
    return {
      id, code: c,
      stuur: (soort, waarde = null) => ref.child('berichten/' + id).set({ nr: Date.now() + Math.random(), soort, waarde: JSON.stringify(waarde) }),
      wijzig: w => { const u = {}; if (w.naam) u.naam = String(w.naam).trim().slice(0, 12); if ('info' in w) u.info = JSON.stringify(w.info); return ik.update(u); }
    };
  }
  return {
    maak, doeMee,
    codeUitLink: () => new URLSearchParams(location.search).get('k') || '',
    opVerbinding: f => start().then(({ db }) => db.ref('.info/connected').on('value', s => f(!!s.val())))
  };
})();
