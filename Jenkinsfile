// CI for Compair. The Jenkins agent needs Go 1.27, uv, Node 24 with pnpm 10, PostgreSQL 16
// binaries on PATH and Docker. FreeCAD is optional: without it the fixture
// reproducibility stage is skipped and the committed fixtures are used as they are.
pipeline {
  agent { label 'compair' }
  options {
    timeout(time: 60, unit: 'MINUTES')
    disableConcurrentBuilds()
  }
  environment {
    COMPAIR_CACHE = "${WORKSPACE}/.data/cache"
    COMPAIR_GEOM = "${WORKSPACE}/workers/geometry/.venv/bin/compair-geom"
    FREECAD = '/Applications/FreeCAD.app/Contents/Resources/bin/freecadcmd'
  }
  stages {
    stage('Build') {
      steps {
        sh 'make setup'
      }
    }
    stage('Migrations') {
      steps {
        // Fresh project-local cluster, every migration applied from zero.
        sh 'rm -rf .pgdata && make migrate'
        sh 'cd db && pnpm exec drizzle-kit check'
      }
    }
    stage('Unit tests') {
      steps {
        sh 'make test'
      }
    }
    stage('Fixtures reproduce') {
      when { expression { fileExists(env.FREECAD) } }
      steps {
        sh '''
          out=$(mktemp -d)
          COMPAIR_FIXTURES_OUT="$out" "$FREECAD" fixtures/generator/run.py > /dev/null
          for p in fixtures/controlled/*/; do
            n=$(basename "$p")
            for f in base.step head.step truth.json; do
              cmp -s "$p$f" "$out/$n/$f" || { echo "$n/$f differs from the generator output"; exit 1; }
            done
          done
        '''
      }
    }
    stage('Revision comparison and analysis agreement') {
      steps {
        sh './scripts/ci-checks.sh'
      }
    }
    stage('Container images') {
      steps {
        sh 'docker compose build'
      }
    }
    stage('Stack smoke test') {
      when { branch 'main' }
      steps {
        sh 'test -f .env || cp .env.example .env'
        sh 'docker compose up -d --wait'
        sh './scripts/smoke.sh'
      }
      post {
        always { sh 'docker compose down -v' }
      }
    }
  }
  post {
    always {
      sh './scripts/pg.sh stop || true'
    }
  }
}
