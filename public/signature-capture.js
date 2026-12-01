(() => {
 const controls = document.querySelector('[data-signature-controls]');
 if (!controls) return;
 const form = controls.closest('form');
 const method = controls.querySelector('[name=signatureMethod]');
 const adoption = controls.querySelector('[name=signatureAdoption]');
 const image = controls.querySelector('[name=signatureImage]');
 const draw = controls.querySelector('[data-signature-draw]');
 const upload = controls.querySelector('[data-signature-upload]');
 const fileInput = upload.querySelector('input');
 const preview = upload.querySelector('img');
 const canvas = draw.querySelector('canvas');
 const status = controls.querySelector('[data-signature-status]');
 const pen = canvas.getContext('2d');
 const maxBytes = Number(controls.dataset.maxBytes);
 const typedFields = document.querySelectorAll('[data-typed-signature] input:not(:disabled)');
 const pngPrefix = 'data:image/png;base64,';
 let stroke, drawing = '', uploaded = '', uploadVersion = 0;

 function announce(message = '') {
  status.hidden = !message;
  status.textContent = message;
 }

 function updateImage() {
  image.value = method.value === 'drawn' ? drawing : method.value === 'uploaded' ? uploaded : '';
  adoption.disabled = !image.value;
  adoption.required = Boolean(image.value);
  adoption.checked = false;
 }

 function changeMethod() {
  const typed = method.value === 'typed';
  draw.hidden = method.value !== 'drawn';
  upload.hidden = method.value !== 'uploaded';
  adoption.closest('label').hidden = typed;
  image.disabled = typed;
  for (const field of typedFields) {
   field.disabled = !typed;
   const group = field.closest('[data-typed-signature]');
   group.hidden = !typed;
   group.nextElementSibling.hidden = typed;
  }
  updateImage();
  announce();
 }

 const point = event => {
  const { left, top, width, height } = canvas.getBoundingClientRect();
  return [(event.clientX - left) * canvas.width / width, (event.clientY - top) * canvas.height / height];
 };
 if (pen) {
  pen.lineCap = pen.lineJoin = 'round';
  pen.lineWidth = 4;
  pen.strokeStyle = '#1c1c24';
  canvas.addEventListener('pointerdown', event => {
   if (stroke || event.button !== 0) return;
   canvas.setPointerCapture(event.pointerId);
   stroke = { id: event.pointerId, point: point(event) };
   adoption.checked = false;
   announce();
  });
  canvas.addEventListener('pointermove', event => {
   if (stroke?.id !== event.pointerId) return;
   const next = point(event);
   if (next[0] === stroke.point[0] && next[1] === stroke.point[1]) return;
   pen.beginPath();
   pen.moveTo(...stroke.point);
   pen.lineTo(...next);
   pen.stroke();
   stroke.point = next;
   stroke.changed = true;
  });
  canvas.addEventListener('lostpointercapture', event => {
   if (stroke?.id !== event.pointerId) return;
   if (stroke.changed) drawing = canvas.toDataURL('image/png');
   stroke = undefined;
   updateImage();
  });
  controls.querySelector('[data-signature-clear]').addEventListener('click', () => {
   pen.clearRect(0, 0, canvas.width, canvas.height);
   drawing = '';
   updateImage();
   announce();
  });
 } else {
  method.querySelector('[value=drawn]').disabled = true;
 }

 fileInput.addEventListener('change', async () => {
  const version = ++uploadVersion;
  const file = fileInput.files[0];
  uploaded = '';
  preview.hidden = true;
  preview.removeAttribute('src');
  updateImage();
  announce();
  if (!file) return;
  try {
   const header = new DataView(await file.slice(0, 24).arrayBuffer());
   if (file.size > maxBytes || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
       header.getUint32(16) > 1024 || header.getUint32(20) > 512) throw Error();
   const url = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(pngPrefix + reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
   });
   if (version !== uploadVersion) return;
   preview.src = url;
   await preview.decode();
   if (version !== uploadVersion) return;
   uploaded = url;
   preview.hidden = false;
   if (method.value === 'uploaded') updateImage();
  } catch {
   if (version === uploadVersion && method.value === 'uploaded') announce(controls.dataset.invalidUpload);
  }
 });

 method.addEventListener('change', changeMethod);
 form.addEventListener('submit', event => {
  if (event.submitter?.formNoValidate || method.value === 'typed' || image.value) return;
  event.preventDefault();
  announce(method.value === 'drawn' ? controls.dataset.missingDrawing : controls.dataset.invalidUpload);
  if (method.value === 'drawn') controls.querySelector('[data-signature-clear]').focus();
  else fileInput.focus();
 });
 controls.disabled = false;
 controls.hidden = false;
 changeMethod();
})();
