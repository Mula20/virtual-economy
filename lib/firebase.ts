import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyAVG0hew9giRanU70AFjQKhCEFa5zeT69E",
  authDomain: "virtual-economy-de5d7.firebaseapp.com",
  projectId: "virtual-economy-de5d7",
  storageBucket: "virtual-economy-de5d7.firebasestorage.app",
  messagingSenderId: "139872278828",
  appId: "1:139872278828:web:5d9ec586d3df626d623489",
  measurementId: "G-6QC6EP2M6R"
};

const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
export const auth = getAuth(app);
export const db = getFirestore(app);