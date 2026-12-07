/* Setup page for the Holiday Rush launcher.
 *
 * The launcher (scripts/compose_start.sh) writes state/status.js about once a second. This page
 * loads it again with a new query each time, because a page opened from disk cannot use fetch.
 * The file only carries enums, integers and base64; everything shown here is set with textContent.
 * There is no percentage: Docker and SCO do not report a trustworthy one, so the current step shows
 * an indeterminate bar and the real signals (elapsed time, last Docker output, setup phase).
 */
(function (global) {
  "use strict";

  const STEPS = ["check", "image", "sco", "data", "panel"];
  const RESULTS = ["running", "failed", "ready", "stopped"];
  const ERRORS = ["docker_missing", "compose_missing", "remote_engine", "context_unavailable", "engine_stopped",
    "not_linux", "check_failed", "port_busy", "disk_low", "network", "preflight_failed", "download_failed",
    "start_failed", "setup_failed", "container_stopped", "timeout", "port_mismatch", "interrupted"];
  const PANEL_URL = "http://127.0.0.1:8762/monday.html";
  const DOCKER_DOCS = "https://docs.docker.com/get-started/get-docker/";
  const STALE_SECONDS = 15;
  const QUIET_OUTPUT_SECONDS = 600;

  const MESSAGES = {
    en: {
      "lang": "Language",
      "title.waiting": "Getting ready to set up RushProof",
      "title.running": "Setting up RushProof",
      "title.failed": "Setup needs your attention",
      "title.stopped": "Setup stopped",
      "title.ready": "RushProof is ready",
      "lead": "Everything runs on this computer, inside Docker. This page follows the launcher window and updates by itself.",
      "meta.elapsed": "Elapsed {time}",
      "meta.ready": "Ready in {time}",
      "meta.output": "Last Docker output {time} ago",
      "notice.waiting": "Waiting for the launcher window. If nothing changes here, check that window.",
      "notice.stale": "No update from the launcher for {time}. If you closed the launcher window, open it again.",
      "notice.quiet": "Docker has printed nothing for {time}. Large downloads can be quiet; check the internet connection if this continues.",
      "state.done": "Done",
      "state.current": "In progress",
      "state.pending": "Waiting",
      "state.failed": "Needs attention",
      "step.check": "Check Docker, local port 8762 and free space",
      "step.image": "Download and prepare the SCO image",
      "step.sco": "Start SCO",
      "step.data": "Load the official data and run the checks",
      "step.panel": "Verify the Monday panel",
      "detail.check": "Looking for Docker, the local engine, port 8762 and at least 11 GiB free in Docker storage.",
      "detail.image": "Docker downloads the pinned InterSystems SCO image and builds RushProof on top of it. The first time can take several minutes; later starts reuse it.",
      "detail.sco": "The SCO instance is starting and will accept queries soon.",
      "detail.data": "Loading the official contest dataset into SCO and checking the Monday decisions.",
      "detail.panel": "Checking that the Monday panel answers from this RushProof container on 127.0.0.1:8762.",
      "ready.opened": "The panel also opened in a new tab. Every decision on it stays in simulation.",
      "ready.plain": "Every decision on the panel stays in simulation.",
      "ready.transition": "Opening the Monday panel. Every decision stays in simulation.",
      "ready.heading": "The Monday panel is ready",
      "ready.open": "Open the Monday panel",
      "ready.stop": "To stop the demo, run docker compose down in the RushProof folder.",
      "error.todo": "What to do",
      "error.log": "Show the setup log",
      "error.retry.interactive": "When it is fixed, press Enter in the launcher window to try again.",
      "error.retry.again": "When it is fixed, open the launcher again.",
      "error.docs": "Docker installation guide",
      "stopped.reason": "The launcher was closed or interrupted before RushProof was ready.",
      "log.summary": "Setup log ({count} lines)",
      "log.summary.empty": "Setup log",
      "privacy": "The setup log stays on this computer. Paths in your home folder are shortened to ~.",
      "time.min": "{min}\u00a0min {sec}\u00a0s",
      "time.sec": "{sec}\u00a0s",
      "live.step": "Step {number} of 5: {title}",
      "live.failed": "Setup needs your attention: {title}",
      "live.ready": "RushProof is ready",
      "err.docker_missing": "Docker is not installed",
      "err.docker_missing.do": ["Install Docker Desktop on macOS or Windows, or Docker Engine with the Compose plugin on Ubuntu.", "Start Docker and wait until it reports that it is running."],
      "err.compose_missing": "Docker Compose is not available",
      "err.compose_missing.do": ["Update Docker Desktop, or install the docker-compose-plugin package on Ubuntu."],
      "err.remote_engine": "Docker points to another computer",
      "err.remote_engine.do": ["Select the local engine with docker context use default, or clear DOCKER_HOST."],
      "err.context_unavailable": "The selected Docker context is unavailable",
      "err.context_unavailable.do": ["Run docker context use default, or choose the local engine in Docker Desktop."],
      "err.engine_stopped": "Docker is not running",
      "err.engine_stopped.do": ["Start Docker Desktop, or start the Docker service on Ubuntu.", "On Ubuntu, if Docker runs and this stays, add your user to the docker group and sign in again."],
      "err.not_linux": "Docker is in Windows container mode",
      "err.not_linux.do": ["In Docker Desktop, choose Switch to Linux containers."],
      "err.check_failed": "Docker did not answer the container check",
      "err.check_failed.do": ["Make sure Docker is running and responsive."],
      "err.port_busy": "Port 8762 is already in use",
      "err.port_busy.do": ["Close the program or container that uses port 8762.", "If RushProof is running from another folder, stop it there with docker compose down."],
      "err.disk_low": "Docker needs more free space",
      "err.disk_low.do": ["Free at least 11 GiB in Docker storage: remove unused images, or raise the disk limit in Docker Desktop settings."],
      "err.network": "The download was interrupted",
      "err.network.do": ["Check the internet connection. Docker keeps the layers it already downloaded."],
      "err.preflight_failed": "The preflight check failed",
      "err.preflight_failed.do": ["Read the setup log for the Docker message."],
      "err.download_failed": "The SCO image could not be prepared",
      "err.download_failed.do": ["Read the setup log for the Docker message.", "Check the internet connection and the free space in Docker."],
      "err.start_failed": "The RushProof container did not start",
      "err.start_failed.do": ["Read the setup log for the Docker message."],
      "err.setup_failed": "Loading the SCO data failed",
      "err.setup_failed.do": ["Run docker compose down in the RushProof folder. This resets the demo data and keeps the download."],
      "err.container_stopped": "The SCO container stopped during setup",
      "err.container_stopped.do": ["Read the setup log.", "If it keeps stopping, give Docker at least 3 GB of memory."],
      "err.timeout": "Setup took longer than 15 minutes",
      "err.timeout.do": ["The container may still be working. Trying again keeps waiting for it.", "To see what it is doing, run docker compose logs rushproof."],
      "err.port_mismatch": "Port 8762 does not lead to this RushProof",
      "err.port_mismatch.do": ["Run docker compose down in this folder."],
      "err.interrupted": "The launcher stopped before finishing",
      "err.interrupted.do": ["Open the launcher again. Docker keeps the layers already downloaded."]
    },
    pt: {
      "lang": "Idioma",
      "title.waiting": "Preparando a instalação do RushProof",
      "title.running": "Instalando o RushProof",
      "title.failed": "A instalação precisa de atenção",
      "title.stopped": "Instalação interrompida",
      "title.ready": "RushProof pronto",
      "lead": "Tudo roda neste computador, dentro do Docker. Esta página acompanha a janela do inicializador e se atualiza sozinha.",
      "meta.elapsed": "Tempo decorrido {time}",
      "meta.ready": "Pronto em {time}",
      "meta.output": "Última saída do Docker há {time}",
      "notice.waiting": "Aguardando a janela do inicializador. Se nada mudar aqui, confira aquela janela.",
      "notice.stale": "Sem notícias do inicializador há {time}. Se você fechou a janela dele, abra de novo.",
      "notice.quiet": "O Docker não escreve nada há {time}. Downloads grandes podem ficar em silêncio; confira a internet se continuar.",
      "state.done": "Concluído",
      "state.current": "Em andamento",
      "state.pending": "Aguardando",
      "state.failed": "Precisa de atenção",
      "step.check": "Verificar Docker, porta local 8762 e espaço livre",
      "step.image": "Baixar e preparar a imagem do SCO",
      "step.sco": "Iniciar o SCO",
      "step.data": "Carregar os dados oficiais e rodar as verificações",
      "step.panel": "Verificar o painel de segunda",
      "detail.check": "Procurando o Docker, o motor local, a porta 8762 e pelo menos 11 GiB livres no armazenamento do Docker.",
      "detail.image": "O Docker baixa a imagem fixada do InterSystems SCO e monta o RushProof sobre ela. Na primeira vez pode levar vários minutos; depois ela é reaproveitada.",
      "detail.sco": "A instância do SCO está iniciando e logo aceitará consultas.",
      "detail.data": "Carregando no SCO o conjunto de dados oficial do concurso e conferindo as decisões de segunda.",
      "detail.panel": "Conferindo se o painel de segunda responde a partir deste contêiner RushProof em 127.0.0.1:8762.",
      "ready.opened": "O painel também abriu em uma nova aba. Toda decisão nele fica em simulação.",
      "ready.plain": "Toda decisão no painel fica em simulação.",
      "ready.transition": "Abrindo o painel de segunda. Toda decisão fica em simulação.",
      "ready.heading": "O painel de segunda está pronto",
      "ready.open": "Abrir o painel de segunda",
      "ready.stop": "Para encerrar a demonstração, rode docker compose down na pasta do RushProof.",
      "error.todo": "O que fazer",
      "error.log": "Mostrar o registro da instalação",
      "error.retry.interactive": "Depois de resolver, pressione Enter na janela do inicializador para tentar de novo.",
      "error.retry.again": "Depois de resolver, abra o inicializador de novo.",
      "error.docs": "Guia de instalação do Docker",
      "stopped.reason": "O inicializador foi fechado ou interrompido antes de o RushProof ficar pronto.",
      "log.summary": "Registro da instalação ({count} linhas)",
      "log.summary.empty": "Registro da instalação",
      "privacy": "O registro fica neste computador. Caminhos da sua pasta pessoal aparecem abreviados como ~.",
      "time.min": "{min}\u00a0min {sec}\u00a0s",
      "time.sec": "{sec}\u00a0s",
      "live.step": "Etapa {number} de 5: {title}",
      "live.failed": "A instalação precisa de atenção: {title}",
      "live.ready": "RushProof pronto",
      "err.docker_missing": "O Docker não está instalado",
      "err.docker_missing.do": ["Instale o Docker Desktop no macOS ou Windows, ou o Docker Engine com o plugin Compose no Ubuntu.", "Inicie o Docker e espere ele indicar que está rodando."],
      "err.compose_missing": "O Docker Compose não está disponível",
      "err.compose_missing.do": ["Atualize o Docker Desktop, ou instale o pacote docker-compose-plugin no Ubuntu."],
      "err.remote_engine": "O Docker aponta para outro computador",
      "err.remote_engine.do": ["Escolha o motor local com docker context use default, ou limpe DOCKER_HOST."],
      "err.context_unavailable": "O contexto do Docker escolhido não está disponível",
      "err.context_unavailable.do": ["Rode docker context use default, ou escolha o motor local no Docker Desktop."],
      "err.engine_stopped": "O Docker não está rodando",
      "err.engine_stopped.do": ["Inicie o Docker Desktop, ou o serviço Docker no Ubuntu.", "No Ubuntu, se o Docker roda e isto continua, adicione seu usuário ao grupo docker e entre de novo."],
      "err.not_linux": "O Docker está no modo de contêineres Windows",
      "err.not_linux.do": ["No Docker Desktop, escolha Switch to Linux containers."],
      "err.check_failed": "O Docker não respondeu à verificação do contêiner",
      "err.check_failed.do": ["Confira se o Docker está rodando e respondendo."],
      "err.port_busy": "A porta 8762 já está em uso",
      "err.port_busy.do": ["Feche o programa ou contêiner que usa a porta 8762.", "Se o RushProof estiver rodando de outra pasta, encerre lá com docker compose down."],
      "err.disk_low": "O Docker precisa de mais espaço livre",
      "err.disk_low.do": ["Libere pelo menos 11 GiB no armazenamento do Docker: remova imagens sem uso ou aumente o limite de disco nas configurações do Docker Desktop."],
      "err.network": "O download foi interrompido",
      "err.network.do": ["Confira a internet. O Docker guarda as camadas que já baixou."],
      "err.preflight_failed": "A verificação inicial falhou",
      "err.preflight_failed.do": ["Leia a mensagem do Docker no registro da instalação."],
      "err.download_failed": "Não foi possível preparar a imagem do SCO",
      "err.download_failed.do": ["Leia a mensagem do Docker no registro da instalação.", "Confira a internet e o espaço livre no Docker."],
      "err.start_failed": "O contêiner do RushProof não iniciou",
      "err.start_failed.do": ["Leia a mensagem do Docker no registro da instalação."],
      "err.setup_failed": "A carga dos dados do SCO falhou",
      "err.setup_failed.do": ["Rode docker compose down na pasta do RushProof. Isso reinicia os dados da demonstração e mantém o download."],
      "err.container_stopped": "O contêiner do SCO parou durante a instalação",
      "err.container_stopped.do": ["Leia o registro da instalação.", "Se continuar parando, dê ao Docker pelo menos 3 GB de memória."],
      "err.timeout": "A instalação passou de 15 minutos",
      "err.timeout.do": ["O contêiner pode ainda estar trabalhando. Tentar de novo continua esperando por ele.", "Para ver o que ele está fazendo, rode docker compose logs rushproof."],
      "err.port_mismatch": "A porta 8762 não leva a este RushProof",
      "err.port_mismatch.do": ["Rode docker compose down nesta pasta."],
      "err.interrupted": "O inicializador parou antes de terminar",
      "err.interrupted.do": ["Abra o inicializador de novo. O Docker guarda as camadas já baixadas."]
    },
    es: {
      "lang": "Idioma",
      "title.waiting": "Preparando la instalación de RushProof",
      "title.running": "Instalando RushProof",
      "title.failed": "La instalación necesita atención",
      "title.stopped": "Instalación detenida",
      "title.ready": "RushProof está listo",
      "lead": "Todo se ejecuta en este equipo, dentro de Docker. Esta página sigue la ventana del lanzador y se actualiza sola.",
      "meta.elapsed": "Tiempo transcurrido {time}",
      "meta.ready": "Listo en {time}",
      "meta.output": "Última salida de Docker hace {time}",
      "notice.waiting": "Esperando la ventana del lanzador. Si aquí no cambia nada, revisa esa ventana.",
      "notice.stale": "Sin noticias del lanzador desde hace {time}. Si cerraste su ventana, ábrelo de nuevo.",
      "notice.quiet": "Docker no escribe nada desde hace {time}. Las descargas grandes pueden ser silenciosas; revisa la conexión si continúa.",
      "state.done": "Hecho",
      "state.current": "En curso",
      "state.pending": "En espera",
      "state.failed": "Requiere atención",
      "step.check": "Comprobar Docker, el puerto local 8762 y el espacio libre",
      "step.image": "Descargar y preparar la imagen de SCO",
      "step.sco": "Iniciar SCO",
      "step.data": "Cargar los datos oficiales y ejecutar las comprobaciones",
      "step.panel": "Verificar el panel del lunes",
      "detail.check": "Buscando Docker, el motor local, el puerto 8762 y al menos 11 GiB libres en el almacenamiento de Docker.",
      "detail.image": "Docker descarga la imagen fijada de InterSystems SCO y construye RushProof sobre ella. La primera vez puede tardar varios minutos; después se reutiliza.",
      "detail.sco": "La instancia de SCO está arrancando y pronto aceptará consultas.",
      "detail.data": "Cargando en SCO el conjunto de datos oficial del concurso y comprobando las decisiones del lunes.",
      "detail.panel": "Comprobando que el panel del lunes responde desde este contenedor RushProof en 127.0.0.1:8762.",
      "ready.opened": "El panel también se abrió en una pestaña nueva. Toda decisión en él queda en simulación.",
      "ready.plain": "Toda decisión en el panel queda en simulación.",
      "ready.transition": "Abriendo el panel del lunes. Toda decisión queda en simulación.",
      "ready.heading": "El panel del lunes está listo",
      "ready.open": "Abrir el panel del lunes",
      "ready.stop": "Para detener la demostración, ejecuta docker compose down en la carpeta de RushProof.",
      "error.todo": "Qué hacer",
      "error.log": "Mostrar el registro de instalación",
      "error.retry.interactive": "Cuando esté resuelto, pulsa Enter en la ventana del lanzador para intentarlo de nuevo.",
      "error.retry.again": "Cuando esté resuelto, abre el lanzador de nuevo.",
      "error.docs": "Guía de instalación de Docker",
      "stopped.reason": "El lanzador se cerró o se interrumpió antes de que RushProof estuviera listo.",
      "log.summary": "Registro de instalación ({count} líneas)",
      "log.summary.empty": "Registro de instalación",
      "privacy": "El registro se queda en este equipo. Las rutas de tu carpeta personal se acortan como ~.",
      "time.min": "{min}\u00a0min {sec}\u00a0s",
      "time.sec": "{sec}\u00a0s",
      "live.step": "Paso {number} de 5: {title}",
      "live.failed": "La instalación necesita atención: {title}",
      "live.ready": "RushProof está listo",
      "err.docker_missing": "Docker no está instalado",
      "err.docker_missing.do": ["Instala Docker Desktop en macOS o Windows, o Docker Engine con el plugin Compose en Ubuntu.", "Inicia Docker y espera a que indique que está en marcha."],
      "err.compose_missing": "Docker Compose no está disponible",
      "err.compose_missing.do": ["Actualiza Docker Desktop, o instala el paquete docker-compose-plugin en Ubuntu."],
      "err.remote_engine": "Docker apunta a otro equipo",
      "err.remote_engine.do": ["Elige el motor local con docker context use default, o vacía DOCKER_HOST."],
      "err.context_unavailable": "El contexto de Docker elegido no está disponible",
      "err.context_unavailable.do": ["Ejecuta docker context use default, o elige el motor local en Docker Desktop."],
      "err.engine_stopped": "Docker no está en marcha",
      "err.engine_stopped.do": ["Inicia Docker Desktop, o el servicio Docker en Ubuntu.", "En Ubuntu, si Docker funciona y esto sigue, añade tu usuario al grupo docker y vuelve a iniciar sesión."],
      "err.not_linux": "Docker está en modo de contenedores Windows",
      "err.not_linux.do": ["En Docker Desktop, elige Switch to Linux containers."],
      "err.check_failed": "Docker no respondió a la comprobación del contenedor",
      "err.check_failed.do": ["Comprueba que Docker está en marcha y responde."],
      "err.port_busy": "El puerto 8762 ya está en uso",
      "err.port_busy.do": ["Cierra el programa o contenedor que usa el puerto 8762.", "Si RushProof se está ejecutando desde otra carpeta, detenlo allí con docker compose down."],
      "err.disk_low": "Docker necesita más espacio libre",
      "err.disk_low.do": ["Libera al menos 11 GiB en el almacenamiento de Docker: elimina imágenes sin uso o aumenta el límite de disco en la configuración de Docker Desktop."],
      "err.network": "La descarga se interrumpió",
      "err.network.do": ["Revisa la conexión a internet. Docker conserva las capas ya descargadas."],
      "err.preflight_failed": "La comprobación inicial falló",
      "err.preflight_failed.do": ["Lee el mensaje de Docker en el registro de instalación."],
      "err.download_failed": "No se pudo preparar la imagen de SCO",
      "err.download_failed.do": ["Lee el mensaje de Docker en el registro de instalación.", "Revisa la conexión y el espacio libre en Docker."],
      "err.start_failed": "El contenedor de RushProof no arrancó",
      "err.start_failed.do": ["Lee el mensaje de Docker en el registro de instalación."],
      "err.setup_failed": "La carga de datos de SCO falló",
      "err.setup_failed.do": ["Ejecuta docker compose down en la carpeta de RushProof. Esto reinicia los datos de la demostración y conserva la descarga."],
      "err.container_stopped": "El contenedor de SCO se detuvo durante la instalación",
      "err.container_stopped.do": ["Lee el registro de instalación.", "Si se sigue deteniendo, asigna a Docker al menos 3 GB de memoria."],
      "err.timeout": "La instalación superó los 15 minutos",
      "err.timeout.do": ["El contenedor puede seguir trabajando. Reintentar sigue esperándolo.", "Para ver qué hace, ejecuta docker compose logs rushproof."],
      "err.port_mismatch": "El puerto 8762 no lleva a este RushProof",
      "err.port_mismatch.do": ["Ejecuta docker compose down en esta carpeta."],
      "err.interrupted": "El lanzador se detuvo antes de terminar",
      "err.interrupted.do": ["Abre el lanzador de nuevo. Docker conserva las capas ya descargadas."]
    },
    zh: {
      "lang": "语言",
      "title.waiting": "正在准备安装 RushProof",
      "title.running": "正在安装 RushProof",
      "title.failed": "安装需要处理",
      "title.stopped": "安装已停止",
      "title.ready": "RushProof 已就绪",
      "lead": "所有内容都在这台电脑的 Docker 中运行。本页面跟随启动器窗口并自动更新。",
      "meta.elapsed": "已用时间 {time}",
      "meta.ready": "用时 {time} 完成",
      "meta.output": "Docker 最近一次输出在 {time} 前",
      "notice.waiting": "正在等待启动器窗口。如果这里没有变化，请查看该窗口。",
      "notice.stale": "启动器已有 {time} 没有更新。如果关闭了启动器窗口，请重新打开。",
      "notice.quiet": "Docker 已有 {time} 没有输出。大文件下载可能没有输出；如果持续如此，请检查网络连接。",
      "state.done": "完成",
      "state.current": "进行中",
      "state.pending": "等待中",
      "state.failed": "需要处理",
      "step.check": "检查 Docker、本地端口 8762 和可用空间",
      "step.image": "下载并准备 SCO 镜像",
      "step.sco": "启动 SCO",
      "step.data": "加载官方数据并运行检查",
      "step.panel": "验证周一面板",
      "detail.check": "正在查找 Docker、本地引擎、端口 8762，以及 Docker 存储中至少 11 GiB 的可用空间。",
      "detail.image": "Docker 下载固定版本的 InterSystems SCO 镜像，并在其上构建 RushProof。首次可能需要几分钟，之后会复用。",
      "detail.sco": "SCO 实例正在启动，很快即可接受查询。",
      "detail.data": "正在将官方竞赛数据集加载到 SCO，并检查周一的决策。",
      "detail.panel": "正在确认周一面板由此 RushProof 容器在 127.0.0.1:8762 上响应。",
      "ready.opened": "面板也已在新标签页中打开。其中的所有决策都只是模拟。",
      "ready.plain": "面板中的所有决策都只是模拟。",
      "ready.transition": "正在打开周一面板。所有决策都只是模拟。",
      "ready.heading": "周一面板已就绪",
      "ready.open": "打开周一面板",
      "ready.stop": "要停止演示，请在 RushProof 文件夹中运行 docker compose down。",
      "error.todo": "处理方法",
      "error.log": "显示安装日志",
      "error.retry.interactive": "处理完成后，在启动器窗口中按 Enter 重试。",
      "error.retry.again": "处理完成后，请重新打开启动器。",
      "error.docs": "Docker 安装指南",
      "stopped.reason": "在 RushProof 就绪之前，启动器已被关闭或中断。",
      "log.summary": "安装日志（{count} 行）",
      "log.summary.empty": "安装日志",
      "privacy": "安装日志只保存在这台电脑上。个人文件夹中的路径缩写为 ~。",
      "time.min": "{min} 分 {sec} 秒",
      "time.sec": "{sec} 秒",
      "live.step": "第 {number} 步，共 5 步：{title}",
      "live.failed": "安装需要处理：{title}",
      "live.ready": "RushProof 已就绪",
      "err.docker_missing": "未安装 Docker",
      "err.docker_missing.do": ["在 macOS 或 Windows 上安装 Docker Desktop，或在 Ubuntu 上安装带 Compose 插件的 Docker Engine。", "启动 Docker，等待其显示正在运行。"],
      "err.compose_missing": "Docker Compose 不可用",
      "err.compose_missing.do": ["更新 Docker Desktop，或在 Ubuntu 上安装 docker-compose-plugin 软件包。"],
      "err.remote_engine": "Docker 指向另一台电脑",
      "err.remote_engine.do": ["使用 docker context use default 选择本地引擎，或清空 DOCKER_HOST。"],
      "err.context_unavailable": "所选的 Docker 上下文不可用",
      "err.context_unavailable.do": ["运行 docker context use default，或在 Docker Desktop 中选择本地引擎。"],
      "err.engine_stopped": "Docker 未运行",
      "err.engine_stopped.do": ["启动 Docker Desktop，或在 Ubuntu 上启动 Docker 服务。", "在 Ubuntu 上，如果 Docker 正在运行但仍出现此提示，请将用户加入 docker 组并重新登录。"],
      "err.not_linux": "Docker 处于 Windows 容器模式",
      "err.not_linux.do": ["在 Docker Desktop 中选择 Switch to Linux containers。"],
      "err.check_failed": "Docker 没有响应容器检查",
      "err.check_failed.do": ["确认 Docker 正在运行且有响应。"],
      "err.port_busy": "端口 8762 已被占用",
      "err.port_busy.do": ["关闭占用端口 8762 的程序或容器。", "如果 RushProof 正从另一个文件夹运行，请在那里运行 docker compose down 停止它。"],
      "err.disk_low": "Docker 需要更多可用空间",
      "err.disk_low.do": ["在 Docker 存储中释放至少 11 GiB：删除未使用的镜像，或在 Docker Desktop 设置中提高磁盘上限。"],
      "err.network": "下载被中断",
      "err.network.do": ["检查网络连接。Docker 会保留已下载的镜像层。"],
      "err.preflight_failed": "预检查失败",
      "err.preflight_failed.do": ["请在安装日志中查看 Docker 的消息。"],
      "err.download_failed": "无法准备 SCO 镜像",
      "err.download_failed.do": ["请在安装日志中查看 Docker 的消息。", "检查网络连接和 Docker 的可用空间。"],
      "err.start_failed": "RushProof 容器未能启动",
      "err.start_failed.do": ["请在安装日志中查看 Docker 的消息。"],
      "err.setup_failed": "SCO 数据加载失败",
      "err.setup_failed.do": ["在 RushProof 文件夹中运行 docker compose down。这会重置演示数据，并保留已下载的内容。"],
      "err.container_stopped": "SCO 容器在安装过程中停止",
      "err.container_stopped.do": ["查看安装日志。", "如果持续停止，请为 Docker 分配至少 3 GB 内存。"],
      "err.timeout": "安装超过 15 分钟",
      "err.timeout.do": ["容器可能仍在运行。重试会继续等待它。", "要查看其状态，请运行 docker compose logs rushproof。"],
      "err.port_mismatch": "端口 8762 没有指向此 RushProof",
      "err.port_mismatch.do": ["在此文件夹中运行 docker compose down。"],
      "err.interrupted": "启动器在完成前已停止",
      "err.interrupted.do": ["重新打开启动器。Docker 会保留已下载的镜像层。"]
    }
  };

  // ---------------------------------------------------------------------------------------------
  // Pure helpers (tested in Node).
  // ---------------------------------------------------------------------------------------------
  function decodeBase64(text) {
    if (typeof text !== "string" || !text || !/^[A-Za-z0-9+/=]+$/.test(text)) return "";
    try {
      const binary = global.atob(text);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new global.TextDecoder("utf-8", {fatal: false}).decode(bytes);
    } catch (error) {
      return "";
    }
  }

  // Terminal escapes, carriage-return redraws, control and bidirectional override characters never
  // reach the page; what remains is plain text.
  function cleanText(text) {
    return String(text)
      .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, "")
      .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
      .replace(/\u001b[@-_]?/g, "")
      .split("\n")
      .map((line) => {
        const parts = line.split("\r").filter((part) => part.length > 0);
        return parts.length ? parts[parts.length - 1] : "";
      })
      .join("\n")
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, "");
  }

  const int = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);

  // Anything outside the contract is dropped: unknown values cannot reach the page.
  function validate(raw) {
    if (!raw || typeof raw !== "object" || raw.v !== 1) return null;
    if (typeof raw.run !== "string" || !/^[0-9]{1,24}$/.test(raw.run)) return null;
    const seq = int(raw.seq);
    const now = int(raw.now);
    const started = int(raw.started);
    if (seq === null || now === null || started === null) return null;
    if (!RESULTS.includes(raw.result) || !STEPS.includes(raw.step)) return null;
    const phase = ["", "sco", "data", "panel"].includes(raw.phase) ? raw.phase : "";
    const error = ERRORS.includes(raw.error) ? raw.error : "";
    return {
      run: raw.run, seq, now, started,
      result: raw.result,
      step: raw.step,
      phase,
      error,
      interactive: raw.interactive === 1,
      opened: raw.opened === 1,
      autoAdvance: raw.auto_advance === 1,
      lastOutput: int(raw.last_output) || 0,
      logLines: int(raw.log_lines) || 0,
      log: cleanText(decodeBase64(raw.log)),
      reason: cleanText(decodeBase64(raw.reason)).trim()
    };
  }

  function stepStates(status) {
    const current = STEPS.indexOf(status.step);
    return STEPS.map((step, index) => {
      if (status.result === "ready") return "done";
      if (index < current) return "done";
      if (index > current) return "pending";
      return status.result === "running" ? "current" : "failed";
    });
  }

  function format(template, vars) {
    return String(template).replace(/\{(\w+)\}/g, (match, key) => (key in (vars || {}) ? String(vars[key]) : match));
  }

  function duration(seconds, lang) {
    const total = Math.max(0, Math.floor(seconds));
    const messages = MESSAGES[lang] || MESSAGES.en;
    return total >= 60
      ? format(messages["time.min"], {min: Math.floor(total / 60), sec: total % 60})
      : format(messages["time.sec"], {sec: total});
  }

  const core = {STEPS, ERRORS, MESSAGES, PANEL_URL, decodeBase64, cleanText, validate, stepStates, format, duration};
  if (typeof module === "object" && module.exports) module.exports = core;

  // ---------------------------------------------------------------------------------------------
  // Page
  // ---------------------------------------------------------------------------------------------
  const doc = global.document;
  if (!doc || !doc.getElementById || !doc.getElementById("ins-steps")) return;

  const $ = (id) => doc.getElementById(id);
  const els = {
    title: $("ins-title"), lead: $("ins-lead"), meta: $("ins-meta"), notice: $("ins-notice"),
    lang: $("ins-lang"), langLabel: $("ins-lang-label"),
    ready: $("ins-ready"), readyTitle: $("ins-ready-title"), readyText: $("ins-ready-text"),
    open: $("ins-open"), stop: $("ins-stop"),
    error: $("ins-error"), errorTitle: $("ins-error-title"), errorReason: $("ins-error-reason"),
    errorTodo: $("ins-error-todo"), errorActions: $("ins-error-actions"), errorRetry: $("ins-error-retry"),
    errorLog: $("ins-error-log"),
    log: $("ins-log"), logSummary: $("ins-log-summary"), logText: $("ins-log-text"),
    privacy: $("ins-privacy"), live: $("ins-live")
  };

  let lang = "en";
  try {
    const stored = global.localStorage.getItem("rushproof-installer-language");
    if (stored && MESSAGES[stored]) lang = stored;
  } catch (error) { /* storage can be unavailable on pages opened from disk */ }

  const t = (key, vars) => format((MESSAGES[lang] && MESSAGES[lang][key]) || MESSAGES.en[key] || key, vars);
  const list = (key) => (MESSAGES[lang] && MESSAGES[lang][key]) || MESSAGES.en[key] || [];

  let status = null;
  let lastChangeAt = Date.now();
  let lastSeq = -1;
  let announced = "";
  let focusedFor = "";
  let counter = 0;
  const openedAt = Date.now();
  let followedRun = null;
  let advancingRun = null;

  global.rushproofInstall = function (raw) {
    const next = validate(raw);
    if (!next) return;
    if (!status || next.run !== status.run || next.seq !== lastSeq) lastChangeAt = Date.now();
    lastSeq = next.seq;
    status = next;
    if (next.autoAdvance && next.result === "running" && next.run !== "0") followedRun = next.run;
    if (next.autoAdvance && next.result === "ready" && followedRun === next.run && advancingRun !== next.run) {
      advancingRun = next.run;
      global.setTimeout(() => {
        if (status.run === next.run && status.result === "ready") global.location.replace(PANEL_URL);
      }, 1500);
    }
    render();
  };

  function setText(node, text) {
    if (node && node.textContent !== text) node.textContent = text;
  }

  function renderStatic() {
    doc.documentElement.lang = lang === "zh" ? "zh-Hans" : lang;
    els.lang.value = lang;
    setText(els.langLabel, t("lang"));
    setText(els.lead, t("lead"));
    setText(els.readyTitle, t("ready.heading"));
    setText(els.open, t("ready.open"));
    setText(els.stop, t("ready.stop"));
    setText(els.errorTodo, t("error.todo"));
    setText(els.errorLog, t("error.log"));
    setText(els.privacy, t("privacy"));
    doc.querySelectorAll(".ins-step").forEach((item) => {
      setText(item.querySelector(".ins-step-title"), t("step." + item.dataset.step));
    });
  }

  function render() {
    renderStatic();
    const now = Date.now();
    if (!status) {
      setText(els.title, t("title.waiting"));
      doc.title = t("title.waiting");
      els.meta.hidden = true;
      els.notice.hidden = now - openedAt < 4000;
      setText(els.notice, t("notice.waiting"));
      return;
    }
    // Time since the launcher last wrote something new; a stopped launcher keeps the clock honest.
    const drift = Math.max(0, (now - lastChangeAt) / 1000);
    const running = status.result === "running";
    const elapsed = status.now - status.started + (running ? drift : 0);

    const title = t("title." + status.result);
    setText(els.title, title);
    doc.title = title;

    // Meta: elapsed time and, while Docker works, how long ago it last printed something.
    const parts = [t(status.result === "ready" ? "meta.ready" : "meta.elapsed", {time: duration(elapsed, lang)})];
    const outputAge = status.lastOutput ? status.now - status.lastOutput + drift : null;
    if (running && status.step === "image" && outputAge !== null) parts.push(t("meta.output", {time: duration(outputAge, lang)}));
    setText(els.meta, parts.join(" · "));
    els.meta.hidden = false;

    // Notices: a launcher that stopped writing, or a download that went quiet for a long time.
    const silent = (now - lastChangeAt) / 1000;
    let notice = "";
    if (running && silent >= STALE_SECONDS) notice = t("notice.stale", {time: duration(silent, lang)});
    else if (running && status.step === "image" && outputAge !== null && outputAge >= QUIET_OUTPUT_SECONDS) notice = t("notice.quiet", {time: duration(outputAge, lang)});
    setText(els.notice, notice);
    els.notice.hidden = !notice;

    // Steps
    const states = stepStates(status);
    doc.querySelectorAll(".ins-step").forEach((item, index) => {
      const state = states[index];
      item.dataset.state = state;
      if (state === "current") item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
      setText(item.querySelector(".ins-state"), t("state." + state));
      setText(item.querySelector(".ins-mark"), state === "done" ? "✓" : state === "failed" ? "!" : String(index + 1));
      setText(item.querySelector(".ins-detail"), state === "current" ? t("detail." + item.dataset.step) : "");
    });

    // Ready
    els.ready.hidden = status.result !== "ready";
    if (status.result === "ready") {
      const readyMessage = advancingRun === status.run ? "ready.transition"
        : status.opened ? "ready.opened" : "ready.plain";
      setText(els.readyText, t(readyMessage));
      if (focusedFor !== status.run + ":ready") {
        focusedFor = status.run + ":ready";
        els.open.focus();
      }
    }

    // Error or stop
    const problem = status.result === "failed" || status.result === "stopped";
    els.error.hidden = !problem;
    if (problem) {
      const code = status.result === "stopped" ? "interrupted" : status.error || "download_failed";
      setText(els.errorTitle, t("err." + code));
      setText(els.errorReason, status.reason || (status.result === "stopped" ? t("stopped.reason") : ""));
      els.errorReason.hidden = !els.errorReason.textContent;
      const key = status.run + ":" + code + ":" + lang;
      if (els.errorActions.dataset.key !== key) {
        els.errorActions.dataset.key = key;
        els.errorActions.replaceChildren(...list("err." + code + ".do").map((text) => {
          const item = doc.createElement("li");
          item.textContent = text;
          return item;
        }));
        if (code === "docker_missing") {
          const item = doc.createElement("li");
          const link = doc.createElement("a");
          link.href = DOCKER_DOCS;
          link.rel = "noopener noreferrer";
          link.target = "_blank";
          link.textContent = t("error.docs");
          item.append(link);
          els.errorActions.append(item);
        }
      }
      setText(els.errorRetry, status.result === "stopped" ? ""
        : t(status.interactive ? "error.retry.interactive" : "error.retry.again"));
      els.errorRetry.hidden = !els.errorRetry.textContent;
      if (focusedFor !== status.run + ":" + code) {
        focusedFor = status.run + ":" + code;
        els.errorTitle.focus();
      }
    }

    // Log
    const logText = status.log || "";
    setText(els.logSummary, status.logLines ? t("log.summary", {count: status.logLines}) : t("log.summary.empty"));
    if (els.logText.textContent !== logText) {
      const pinned = els.logText.scrollHeight - els.logText.scrollTop - els.logText.clientHeight < 24;
      els.logText.textContent = logText;
      if (pinned) els.logText.scrollTop = els.logText.scrollHeight;
    }

    // One announcement per step or result change, never every second.
    const index = STEPS.indexOf(status.step);
    const message = status.result === "ready" ? t("live.ready")
      : problem ? t("live.failed", {title: els.errorTitle.textContent})
        : t("live.step", {number: index + 1, title: t("step." + status.step)});
    const announceKey = status.run + ":" + status.result + ":" + status.step + ":" + lang;
    if (announced !== announceKey) {
      announced = announceKey;
      setText(els.live, message);
    }
  }

  function poll() {
    const script = doc.createElement("script");
    counter += 1;
    script.src = "state/status.js?n=" + counter + "-" + Date.now();
    const done = () => {
      script.remove();
      global.setTimeout(poll, 1000);
    };
    script.onload = done;
    script.onerror = done;
    doc.head.append(script);
  }

  els.lang.addEventListener("change", () => {
    if (!MESSAGES[els.lang.value]) return;
    lang = els.lang.value;
    try { global.localStorage.setItem("rushproof-installer-language", lang); } catch (error) { /* optional */ }
    render();
  });

  els.errorLog.addEventListener("click", (event) => {
    event.preventDefault();
    els.log.open = true;
    els.logText.focus();
    els.logText.scrollTop = els.logText.scrollHeight;
  });

  els.open.href = PANEL_URL;
  render();
  global.setInterval(render, 1000);
  poll();
})(typeof window !== "undefined" ? window : globalThis);
