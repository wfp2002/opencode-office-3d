Claro! Organizei o README com a formatação padrão do GitHub, usando títulos hierárquicos, blocos de código, listas, destaques e caminhos formatados. Não alterei o conteúdo nem os comandos, apenas a apresentação.

Escrita

OpenCode Office 3D - Instalação e Configuração

1. Clone o repositório e instale as dependências

bash

git clone https://github.com/wfp2002/opencode-office-3d.git

cd opencode-office-3d

npm install


2. Setup

Execute o comando abaixo para criar a configuração, gerar o token, realizar o build e detectar o OpenCode:

bash

npm run setup


Importante: Durante a execução, escolha a opção 3 para não instalar nada, nem mesmo o plugin do Claude. Será utilizado diretamente o banco de dados do OpenCode.

O setup também instala o arquivo:

C:\Users\Usuario\.agent-office-3d\config.json

Esse arquivo contém as configurações para o comportamento dos agentes 3D.

O que o npm run setup faz?

- Cria C:\Users\Usuario\.agent-office-3d\config.json com token aleatório.
- Builda o projeto (app + server).
- Detecta OpenCode/Claude Code.
- Pergunta onde instalar hooks (opcional).

3. Instalação da integração OpenCode (Global)

Execute o comando abaixo para configurar a integração globalmente no OpenCode:

bash

npm run hooks:opencode:install -- --settings-file "C:\Users\Usuario\.config\opencode\opencode.json" --yes


Possível problema durante a instalação

Pode ser que, ao executar o comando acima, apareça uma mensagem informando que o OpenCode não está instalado ou não foi encontrado.

Isso acontece porque o script procura pelo executável opencode.exe, mas o CLI se chama opencode-cli.exe.

Solução: Basta fazer uma cópia do arquivo opencode-cli.exe e renomeá-la para opencode.exe no seguinte diretório:

C:\Users\Usuario\AppData\Local\Programs\ai.opencode.desktop\resources

O que o hooks:opencode:install faz?

- Copia o poller para C:\Users\Usuario\.agent-office-3d\bin\.
- Adiciona uma entrada no arquivo C:\Users\Usuario\.config\opencode\opencode.json apontando para o poller.
- Configura token/porta automaticamente.

4. Inicie o serviço

bash

npm start


5. Crie os agentes dentro do projeto

Dentro do projeto em que você deseja trabalhar, crie a seguinte estrutura de diretórios:

Exemplo de caminho:

C:\Users\Usuario\Documents\Opencode-Projects\Todolist\.opencode\agents

Os arquivos estão disponíveis dentro da pasta examples deste repositório. Basta copiá-los para o diretório do projeto em que deseja trabalhar.

Crie os seguintes agentes:

Arquivo | Mode
architect.md | subagente
reviewer.md | subagente
security.md | subagente
orchestrator.md | primary

6. Modelos de prompts para utilizar os agentes

Os modelos de prompts estão disponíveis dentro do diretório examples deste repositório.

Para utilizá-los:

1. Abra o projeto no OpenCode.
2. Selecione o agente orchestrator na barra do OpenCode.
3. Copie e cole os prompts de exemplo para analisar o projeto.

Após executar os prompts, você poderá verificar no Office 3D Web os funcionários entrando no escritório e realizando suas atividades.

7. Modelo de opencode.json para habilitar o MCP do Playwright

Para habilitar o MCP do Playwright e permitir que os agentes realizem testes abrindo o navegador web, utilize o arquivo:

opencode-modelo-mcp.json

Esse arquivo está disponível dentro da pasta examples deste repositório.

Basta copiá-lo para a pasta do projeto que está utilizando e salvá-lo com o nome:

opencode.json
