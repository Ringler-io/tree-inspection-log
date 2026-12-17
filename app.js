(function () {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };

  var el = {
    gate: $('#gate'),
    gateTitle: $('#gate-title'),
    gateMsg: $('#gate-msg'),
    header: $('#header'),
    app: $('#app'),
    bar: $('#bar'),
    list: $('#list'),
    empty: $('#empty'),
    countBadge: $('#count-badge'),
    syncBadge: $('#sync-badge'),
    viewList: $('#view-list'),
    viewMap: $('#view-map'),
    map: $('#map'),
    mapEmpty: $('#map-empty'),
    tabList: $('#tab-list'),
    tabMap: $('#tab-map'),
    btnAdd: $('#btn-add'),
    sheet: $('#sheet'),
    backdrop: $('#sheet-backdrop'),
    sheetTitle: $('#sheet-title'),
    form: $('#tree-form'),
    species: $('#f-species'),
    height: $('#f-height'),
    photo: $('#f-photo'),
    photoPreview: $('#photo-preview'),
    photoImg: $('#photo-img'),
    gpsBtn: $('#btn-gps'),
    gpsStatus: $('#gps-status'),
    notes: $('#f-notes'),
    cancel: $('#btn-cancel'),
    save: $('#btn-save'),
    toast: $('#toast')
  };

  var records = [];            // today's trees
  var map = null;              // Leaflet map
  var mapInited = false;
  var markers = [];
  var editingId = null;        // record id while editing, null while adding
  var photoFile = null;        // newly chosen File (not yet uploaded)
  var existingPhotoId = null; // photo id already stored on the record
  var treeLoc = null;          // {lat, lng}
  var sheetToken = 0;         // guards async photo previews against stale renders
  var deleteArm = null;       // record id armed for delete
  var deleteTimer = null;
  var toastTimer = null;

  // ---------- helpers ----------

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function healthLabel(h) {
    return { good: 'Good', fair: 'Fair', poor: 'Poor' }[h] || 'Fair';
  }

  function getHealth() {
    var checked = document.querySelector('input[name="health"]:checked');
    return checked ? checked.value : 'good';
  }

  function setHealth(h) {
    var input = document.getElementById('h-' + (h || 'good')) || $('#h-good');
    input.checked = true;
  }

  function fmtTime(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    try {
      return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    } catch (e) {
      return '';
    }
  }

  function isToday(r) {
    var ts = r._created || r._updated;
    if (!ts) return true; // a local record still waiting to sync — keep it visible
    var d = new Date(ts);
    var n = new Date();
    return d.getFullYear() === n.getFullYear() &&
      d.getMonth() === n.getMonth() &&
      d.getDate() === n.getDate();
  }

  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove('show'); }, 2600);
  }

  // ---------- gate ----------

  function showGate(kind) {
    if (kind === 'crew') {
      el.gateTitle.textContent = 'Crew only';
      el.gateMsg.textContent =
        'This log is just for the crew. Ask the owner for your crew link, ' +
        'open it once on this phone, and your inspections will show up here.';
    } else {
      el.gateTitle.textContent = 'Almost there';
      el.gateMsg.textContent =
        'The app could not finish loading on this phone. Find a spot with a bit of signal ' +
        'and open it once — after that it works with no signal.';
    }
    el.gate.hidden = false;
  }

  // ---------- init ----------

  function init() {
    if (!window.ringler) { showGate('load'); return; }
    if (!ringler.crew) { showGate('crew'); return; }

    el.header.hidden = false;
    el.app.hidden = false;
    el.bar.hidden = false;

    el.tabList.addEventListener('click', function () { switchView('list'); });
    el.tabMap.addEventListener('click', function () { switchView('map'); });
    el.btnAdd.addEventListener('click', function () { openSheet(null); });
    el.cancel.addEventListener('click', closeSheet);
    el.backdrop.addEventListener('click', closeSheet);

    el.photo.addEventListener('change', function () {
      var f = el.photo.files && el.photo.files[0];
      photoFile = f || null;
      if (f) {
        el.photoImg.src = URL.createObjectURL(f);
        el.photoPreview.hidden = false;
      }
    });

    el.gpsBtn.addEventListener('click', pinLocation);

    el.form.addEventListener('submit', saveTree);

    ringler.on('sync', onSync);

    refresh();
  }

  // ---------- data + sync ----------

  function refresh() {
    return ringler.list('trees').then(function (res) {
      records = (res && res.records ? res.records : []).filter(isToday);
    }).catch(function () {
      records = [];
    }).then(function () {
      renderList();
      renderMap();
      el.countBadge.textContent = records.length + ' today';
      updatePending();
    });
  }

  function setPending(n) {
    if (n > 0) {
      el.syncBadge.hidden = false;
      el.syncBadge.textContent = n + ' waiting for signal';
    } else {
      el.syncBadge.hidden = true;
    }
  }

  function setPendingFrom(v) {
    var n = typeof v === 'number' ? v : (v && typeof v.count === 'number' ? v.count : 0);
    setPending(n);
  }

  function updatePending() {
    try {
      var p = ringler.pending();
      if (p && typeof p.then === 'function') {
        p.then(setPendingFrom, function () {});
      } else {
        setPendingFrom(p);
      }
    } catch (e) { /* pending check is best-effort */ }
  }

  function onSync(e) {
    setPending(e && typeof e.pending === 'number' ? e.pending : 0);
    refresh(); // something synced; the list may have changed
  }

  // ---------- list ----------

  function renderList() {
    el.list.innerHTML = '';
    el.empty.hidden = records.length > 0;

    records.forEach(function (r) {
      el.list.appendChild(treeItem(r));
    });
  }

  function treeItem(r) {
    var li = document.createElement('li');
    li.className = 'tree';

    // photo thumb (or placeholder)
    if (r.photo) {
      var img = document.createElement('img');
      img.className = 'thumb';
      img.alt = 'Photo of ' + (r.species || 'tree');
      li.appendChild(img);
      Promise.resolve()
        .then(function () { return ringler.photoUrl(r.photo); })
        .then(function (url) { img.src = url; })
        .catch(function () {
          var ph = document.createElement('div');
          ph.className = 'thumb-empty';
          ph.textContent = '🌳';
          li.replaceChild(ph, img);
        });
    } else {
      var ph = document.createElement('div');
      ph.className = 'thumb-empty';
      ph.textContent = '🌳';
      li.appendChild(ph);
    }

    var body = document.createElement('div');
    body.className = 'tree-body';

    var top = document.createElement('div');
    top.className = 'tree-top';
    var name = document.createElement('strong');
    name.textContent = r.species || 'Tree';
    var chip = document.createElement('span');
    chip.className = 'health h-' + (r.health || 'fair');
    chip.textContent = healthLabel(r.health);
    top.appendChild(name);
    top.appendChild(chip);
    body.appendChild(top);

    var meta = document.createElement('div');
    meta.className = 'tree-meta';
    var bits = [];
    if (r.height_ft != null && r.height_ft !== '') bits.push(r.height_ft + ' ft');
    var t = fmtTime(r._created || r._updated);
    if (t) bits.push(t);
    if (r.location && typeof r.location.lat === 'number') bits.push('📍 pinned');
    meta.textContent = bits.join(' · ');
    body.appendChild(meta);

    if (r.notes) {
      var notes = document.createElement('div');
      notes.className = 'tree-notes';
      notes.textContent = r.notes;
      body.appendChild(notes);
    }

    var actions = document.createElement('div');
    actions.className = 'tree-actions';

    var editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', function () { openSheet(r); });

    var delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', function () { onDelete(r, delBtn); });

    actions.appendChild(editBtn);
    actions.appendChild(delBtn);
    body.appendChild(actions);

    li.appendChild(body);
    return li;
  }

  function onDelete(r, btn) {
    if (deleteArm === r.id) {
      clearTimeout(deleteTimer);
      deleteArm = null;
      btn.classList.remove('armed');
      btn.textContent = 'Delete';
      doDelete(r);
      return;
    }
    deleteArm = r.id;
    btn.classList.add('armed');
    btn.textContent = 'Tap again to delete';
    clearTimeout(deleteTimer);
    deleteTimer = setTimeout(function () {
      deleteArm = null;
      btn.classList.remove('armed');
      btn.textContent = 'Delete';
    }, 3000);
  }

  function doDelete(r) {
    Promise.resolve(ringler.remove('trees', r.id))
      .then(function () {
        toast('Tree deleted');
        refresh();
      })
      .catch(function () {
        toast('Could not delete — try again');
      });
  }

  // ---------- map ----------

  function switchView(v) {
    el.viewList.hidden = v !== 'list';
    el.viewMap.hidden = v !== 'map';
    el.tabList.classList.toggle('active', v === 'list');
    el.tabMap.classList.toggle('active', v === 'map');
    if (v === 'map') {
      ensureMap();
      renderMap();
      if (map) setTimeout(function () { map.invalidateSize(); }, 60);
    }
  }

  function ensureMap() {
    if (mapInited || !window.L) return;
    map = L.map('map');
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);
    mapInited = true;
  }

  function renderMap() {
    if (!mapInited) return;

    markers.forEach(function (m) { m.remove(); });
    markers = [];

    var pts = [];
    records.forEach(function (r) {
      if (!r.location || typeof r.location.lat !== 'number' || typeof r.location.lng !== 'number') return;
      var latlng = [r.location.lat, r.location.lng];
      pts.push(latlng);
      var label = '<strong>' + esc(r.species || 'Tree') + '</strong><br>' +
        (r.height_ft != null && r.height_ft !== '' ? esc(r.height_ft) + ' ft · ' : '') +
        esc(healthLabel(r.health));
      markers.push(L.marker(latlng).addTo(map).bindPopup(label));
    });

    el.mapEmpty.hidden = pts.length > 0;
    if (pts.length > 0) {
      map.fitBounds(pts, { padding: [36, 36], maxZoom: 15 });
    } else if (map.getZoom() === 0 || !map._loaded) {
      map.setView([39.5, -98.35], 3);
    }
  }

  // ---------- sheet (add / edit) ----------

  function openSheet(r) {
    sheetToken += 1;
    var token = sheetToken;

    editingId = r ? r.id : null;
    photoFile = null;
    existingPhotoId = r ? r.photo : null;
    treeLoc = (r && r.location && typeof r.location.lat === 'number')
      ? { lat: r.location.lat, lng: r.location.lng }
      : null;

    el.sheetTitle.textContent = r ? 'Edit tree' : 'Log a tree';
    el.species.value = r ? (r.species || '') : '';
    el.height.value = (r && r.height_ft != null && r.height_ft !== '') ? r.height_ft : '';
    setHealth(r ? r.health : 'good');
    el.notes.value = r ? (r.notes || '') : '';
    el.photo.value = '';
    el.photoPreview.hidden = true;
    el.photoImg.removeAttribute('src');
    el.gpsStatus.textContent = treeLoc ? 'Pinned' : 'Not set';
    el.save.textContent = r ? 'Save changes' : 'Save tree';
    el.save.disabled = false;

    if (existingPhotoId) {
      Promise.resolve()
        .then(function () { return ringler.photoUrl(existingPhotoId); })
        .then(function (url) {
          if (token !== sheetToken) return; // sheet was reset meanwhile
          el.photoImg.src = url;
          el.photoPreview.hidden = false;
        })
        .catch(function () { /* no preview possible; record still keeps its photo */ });
    }

    el.backdrop.classList.add('open');
    el.sheet.classList.add('open');
  }

  function closeSheet() {
    sheetToken += 1;
    editingId = null;
    photoFile = null;
    existingPhotoId = null;
    treeLoc = null;
    el.backdrop.classList.remove('open');
    el.sheet.classList.remove('open');
    el.form.reset();
    setHealth('good');
    el.photoPreview.hidden = true;
    el.photoImg.removeAttribute('src');
    el.gpsStatus.textContent = 'Not set';
    el.save.textContent = 'Save tree';
    el.save.disabled = false;
  }

  function pinLocation() {
    el.gpsBtn.disabled = true;
    el.gpsStatus.textContent = 'Getting location…';
    Promise.resolve()
      .then(function () { return ringler.locate(); })
      .then(function (loc) {
        treeLoc = { lat: loc.lat, lng: loc.lng };
        var acc = loc.accuracy != null ? Math.round(loc.accuracy) : null;
        el.gpsStatus.textContent = acc != null
          ? 'Pinned · within ' + acc + ' m'
          : 'Pinned';
      })
      .catch(function () {
        treeLoc = null;
        el.gpsStatus.textContent = 'Could not get a fix — try again in the open';
      })
      .then(function () { el.gpsBtn.disabled = false; });
  }

  function saveTree(ev) {
    ev.preventDefault();

    var species = el.species.value.trim();
    if (!species) {
      toast('Add a species first');
      el.species.focus();
      return;
    }

    var heightVal = parseFloat(el.height.value);
    var wasEditing = !!editingId;
    var id = editingId;

    var data = {
      species: species,
      height_ft: isNaN(heightVal) ? null : heightVal,
      health: getHealth(),
      notes: el.notes.value.trim(),
      location: treeLoc ? { lat: treeLoc.lat, lng: treeLoc.lng } : null
    };

    el.save.disabled = true;
    el.save.textContent = 'Saving…';

    var done = function () {
      closeSheet();
      toast(wasEditing ? 'Tree updated' : 'Tree logged');
      refresh();
    };

    var fail = function () {
      el.save.disabled = false;
      el.save.textContent = wasEditing ? 'Save changes' : 'Save tree';
      toast('Could not save — try again');
    };

    var store = function (photoId) {
      if (photoId) data.photo = photoId;
      else if (existingPhotoId) data.photo = existingPhotoId;
      else data.photo = null;

      var op = wasEditing
        ? ringler.update('trees', id, data)
        : ringler.add('trees', data);
      return Promise.resolve(op);
    };

    if (photoFile) {
      Promise.resolve()
        .then(function () { return ringler.upload(photoFile); })
        .then(function (up) {
          return (up && up.id) ? up.id : (up && up.local);
        })
        .then(store)
        .then(done, fail);
    } else {
      Promise.resolve().then(store).then(done, fail);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
