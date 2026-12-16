# 1. Clone e instale dependências
git clone https://github.com/wfp2002/opencode-office-3d.git

cd opencode-office-3d

npm install

# 2. Setup (cria config, token, builda, detecta OpenCode)

npm run setup (aqui escolher a opcao 3 pra nao instalar nada, nem plugin do claude, sera usado direto do banco de dados do opencode)

Ele tambem instala o arquivo: C:\Users\Usuario\\.agent-office-3d\config.json com configs para o comportamento dos agentes 3d

# 3. Instala integração OpenCode (configura C:\Users\Usuario\\.config\opencode\opencode.json) -> Global

npm run hooks:opencode:install -- --settings-file "C:\Users\Usuario\\.config\opencode\opencode.json" --yes

-> Pode ser que ao rodar o comando acima aparece que o opencode nao esta instalado ou nao encontrado, é que o script busca o opencode.exe e o cli se chama opencode-cli.exe entao apenas faca uma copia do opencode-cli.exe para opencode.exe no diretorio (C:\Users\Usuario\AppData\Local\Programs\ai.opencode.desktop\resources)

O que npm run setup faz..:

Cria C:\Users\Usuario\\.agent-office-3d\config.json com token aleatório

Builda o projeto (app + server)

Detecta OpenCode/Claude Code

Pergunta onde instalar hooks (opcional)

O que hooks:opencode:install faz:

Copia poller para C:\Users\Usuario\\.agent-office-3d\bin\

Adiciona entrada no C:\Users\Usuario\\.config\opencode\opencode.json apontando pro poller

Configura token/porta automaticamente


# 4. Inicia o serviço

npm start

# 5. Criar alguns agents dentro do projeto que for trabalhar por exemplo: (C:\Users\Usuario\Documents\Opencode-Projects\Todolist\\.opencode\agents) criar os arquivos: 

Os arquivos estao dentro da pasta --examples-- desse repo para ser copiado para o diretorio do projeto que for trabalhar para usar os agentes

architect.md (como mode: subagente)

reviewer.md (como mode: subagente)

security.md (como mode: subagente)

orchestrator.md (como mode: primary)

# 6. Prompt modelos para usar os agentes

Os modelos de prompt estao dentro do diretorio --examples-- desse repo para usar com o projeto selecionando o agente orchestrator na barra do opencode e colando os prompts de exemplo para analisar o projeto.

Apos executar os prompts pode checar no office 3d web os funcionarios entrando no ofiice e fazendo suas atividades

# 7. Modelo de opencode.json pra colar dentro da pasta do projeto para habilitar o MCP doi PlayWright para testar abrindo navegador web.

O arquivo opencode-modelo-mcp.json esta dentro da pasta --examples-- desse repo, so salvar na pasta do projeto que esta usando como opencode.json


