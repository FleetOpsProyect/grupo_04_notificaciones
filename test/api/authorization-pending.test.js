// STRIX-01/F6-03: pruebas preparadas para cuando exista autorización por objeto (decisión de
// arquitectura pendiente: política por recurso en API Gateway o owner/tenant en el servicio).
// No se ejecutan todavía: el servicio no implementa auth propia y delega la autenticación de
// usuarios en API Gateway/Cognito. Al cerrar la dependencia se convierten en pruebas reales contra
// el Gateway o contra el servicio, según la decisión, y se marca STRIX-01 como corregido.

describe('STRIX-01: autorización por objeto (pendiente de dependencia externa)', () => {
  test.todo('sin token responde 401');
  test.todo('con token de otro usuario, GET /notifications/{id} responde 403/404 uniforme');
  test.todo('con token del dueño, GET /notifications/{id} responde 200');
  test.todo('con token del dueño, PUT /notifications/{id}/acknowledgement responde 200');
  test.todo('con token de otro usuario, PUT /notifications/{id}/acknowledgement responde 403/404');
  test.todo('el listado solo devuelve notificaciones del llamante');
});
