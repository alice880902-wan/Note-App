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

/** 監聽雲端閃卡進度、閱讀紀錄、錯題紀錄與書籤筆記 */
export function subscribeUserSync(uid, { onSrs, onReads, onQuiz, onNotes }) {
  const srsRef = doc(db, 'users', uid, 'sync', 'srs');
  const readsRef = doc(db, 'users', uid, 'sync', 'reads');
  const quizRef = doc(db, 'users', uid, 'sync', 'quiz');
  const notesRef = doc(db, 'users', uid, 'sync', 'notes');

  const unsub1 = onSnapshot(
    srsRef,
    (snap) => onSrs?.(snap.exists() ? snap.data().items || {} : null),
    (err) => reportError('onSnapshot', srsRef.path, err),
  );
  const unsub2 = onSnapshot(
    readsRef,
    (snap) => onReads?.(snap.exists() ? snap.data().items || {} : null),
    (err) => reportError('onSnapshot', readsRef.path, err),
  );
  const unsub3 = onSnapshot(
    quizRef,
    (snap) => onQuiz?.(snap.exists() ? snap.data().items || {} : null),
    (err) => reportError('onSnapshot', quizRef.path, err),
  );
  const unsub4 = onSnapshot(
    notesRef,
    (snap) => onNotes?.(snap.exists() ? snap.data().items || {} : null),
    (err) => reportError('onSnapshot', notesRef.path, err),
  );

  return () => { unsub1(); unsub2(); unsub3(); unsub4(); };
}

const timers = {};
function pushDoc(uid, name, items, delay = 600) {
  if (!uid) return;
  clearTimeout(timers[name]);
  timers[name] = setTimeout(async () => {
    const ref = doc(db, 'users', uid, 'sync', name);
    try {
      await setDoc(ref, { items, updatedAt: Date.now() }, { merge: true });
    } catch (err) {
      reportError('setDoc', ref.path, err);
    }
  }, delay);
}

export const pushSrsCloud = (uid, items) => pushDoc(uid, 'srs', items, 600);
export const pushReadsCloud = (uid, items) => pushDoc(uid, 'reads', items, 800);
export const pushQuizCloud = (uid, items) => pushDoc(uid, 'quiz', items, 700);
export const pushNotesCloud = (uid, items) => pushDoc(uid, 'notes', items, 700);
