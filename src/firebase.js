// Firebase Auth（Google 登入）＋ Firestore 跨裝置同步（閱讀紀錄與閃卡進度）
import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { doc, getFirestore, onSnapshot, setDoc } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
const provider = new GoogleAuthProvider();

function reportError(operationType, path, err) {
  const u = auth.currentUser;
  console.error(JSON.stringify({
    error: err?.message || String(err),
    operationType,
    path,
    authInfo: u ? { uid: u.uid, email: u.email } : null,
  }));
}

export function initAuth(onChange) {
  return onAuthStateChanged(auth, onChange);
}

export async function signInGoogle() {
  return signInWithPopup(auth, provider);
}

export async function signOutGoogle() {
  return signOut(auth);
}

/** 監聽雲端閃卡進度與閱讀紀錄 */
export function subscribeUserSync(uid, { onSrs, onReads }) {
  const srsRef = doc(db, 'users', uid, 'sync', 'srs');
  const readsRef = doc(db, 'users', uid, 'sync', 'reads');

  const unsub1 = onSnapshot(
    srsRef,
    (snap) => {
      if (snap.exists()) onSrs(snap.data().items || {});
      else onSrs(null);
    },
    (err) => reportError('onSnapshot', srsRef.path, err),
  );
  const unsub2 = onSnapshot(
    readsRef,
    (snap) => {
      if (snap.exists()) onReads(snap.data().items || {});
      else onReads(null);
    },
    (err) => reportError('onSnapshot', readsRef.path, err),
  );

  return () => { unsub1(); unsub2(); };
}

let srsTimer = null;
export function pushSrsCloud(uid, items) {
  if (!uid) return;
  clearTimeout(srsTimer);
  srsTimer = setTimeout(async () => {
    const ref = doc(db, 'users', uid, 'sync', 'srs');
    try {
      await setDoc(ref, { items, updatedAt: Date.now() }, { merge: true });
    } catch (err) {
      reportError('setDoc', ref.path, err);
    }
  }, 600);
}

let readsTimer = null;
export function pushReadsCloud(uid, items) {
  if (!uid) return;
  clearTimeout(readsTimer);
  readsTimer = setTimeout(async () => {
    const ref = doc(db, 'users', uid, 'sync', 'reads');
    try {
      await setDoc(ref, { items, updatedAt: Date.now() }, { merge: true });
    } catch (err) {
      reportError('setDoc', ref.path, err);
    }
  }, 800);
}
