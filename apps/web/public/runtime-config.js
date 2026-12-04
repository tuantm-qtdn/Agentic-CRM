// Cấu hình lúc chạy. Bản build tĩnh dùng giá trị VITE_* lúc build; serve.mjs thay file này bằng
// giá trị từ biến môi trường CRM_* để một bản build chạy được ở nhiều môi trường (staging, production).
window.__CRM_CONFIG__ = window.__CRM_CONFIG__ || {};
