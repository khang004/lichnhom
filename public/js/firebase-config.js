// Thay các giá trị bên dưới bằng cấu hình từ Firebase Console của bạn
// (Project Settings -> Your apps -> Web app -> firebaseConfig)
export const firebaseConfig = {
  apiKey: "AIzaSyCrLyyNfHdZFcv99-tay_WYwBalEXixO3k",
  authDomain: "makeup-43b9a.firebaseapp.com",
  projectId: "makeup-43b9a",
  storageBucket: "makeup-43b9a.firebasestorage.app",
  messagingSenderId: "915419046298",
  appId: "1:915419046298:web:cf8233959c56091a085a23",
  measurementId: "G-N70K6L2QK8"
};

export function isFirebaseConfigured() {
  return Boolean(
    firebaseConfig.apiKey &&
    !firebaseConfig.apiKey.startsWith('YOUR_') &&
    firebaseConfig.projectId &&
    !firebaseConfig.projectId.startsWith('YOUR_')
  );
}
