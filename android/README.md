# ALVES PRO — player Android nativo

Este módulo Android usa **AndroidX Media3 / ExoPlayer** para reprodução nativa de IPTV.

## Recursos incluídos
- Login Xtream Codes (servidor, usuário e senha).
- Importação de playlist M3U por URL.
- Lista de canais ao vivo.
- Reprodução automática ao selecionar um canal.
- HLS (.m3u8) e MPEG-TS (.ts), com tentativa de formato alternativo.
- Controles de reprodução Media3 e indicador de buffering.
- Layout adaptável a telefone e Android TV/TV Box.

## Gerar APK
O workflow GitHub Actions `.github/workflows/android-apk.yml` compila o APK de depuração quando o módulo Android muda. O artefato será publicado na execução do workflow.

Também é possível abrir a pasta `android` no Android Studio e executar `gradle :app:assembleDebug`.

## Observações de teste
O projeto requer teste em aparelho real com dados válidos do provedor. O endereço de servidor isolado não autentica o usuário: informe servidor, usuário e senha no próprio app. Não compartilhe senha no repositório nem em conversas.

O player é nativo Android. O site HTML existente permanece no repositório sem alterações.
