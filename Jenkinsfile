#!groovy​

@Library('dependency-track')

def app
def imageName="chat-bib"
def imageLabel=BUILD_NUMBER

def DT_TEAM_NAME = "ai-team"
def DT_PROJECT_TYPE = "javascript"
def OUTPUT_FOLDER = "./dependency-track-folder"
def SBOM_TYPE = "application"
def DT_PROJECTS = [
    [folder: "."],
].collect { project ->
    [
        folder: project.folder,
        sbomType: project.sbomType ?: SBOM_TYPE,
        teamName: project.teamName ?: DT_TEAM_NAME,
        projectType: project.projectType ?: DT_PROJECT_TYPE,
        outputFolder: project.outputFolder ?: OUTPUT_FOLDER
    ]
}

pipeline {
    agent {
        label 'devel12'
    }
    triggers{
        gitlab(
            triggerOnPush: true,
            branchFilterType: "All",
            includeBranchesSpec: "*",
        )
		upstream(
			upstreamProjects: 'Docker-base-node,Docker-base-node-bump-trigger', 
			threshold: hudson.model.Result.SUCCESS
		)
    }
    environment {
        DOCKER_TAG = "${imageLabel}"
        IMAGE = "${imageName}${env.BRANCH_NAME != 'main' ? "-${env.BRANCH_NAME.toLowerCase()}" : ''}:${BUILD_NUMBER}"
        DOCKER_COMPOSE_NAME = "compose-${IMAGE}"
        // we need to use metascrums gitlab token .. for the metascrum bot in deploy stage
        GITLAB_PRIVATE_TOKEN = credentials("isworker-gitlab-api-token")
        REPOSITORY = "https://docker-ai.artifacts.dbccloud.dk"
    }
    stages {
        stage("Supply-chain gate") {
            agent {
                docker {
                    label 'devel12'
                    image "docker-dbc.artifacts.dbccloud.dk/dbc-node:node25"
                    alwaysPull true
                }
            }
            steps {
                script {
                    for (def project : DT_PROJECTS) {
                        dir(project.folder) {
                            generateSbomNpm(
                                sbomType: project.sbomType,
                                outputFolder: project.outputFolder
                            )
                            dependencyTrackGate(
                                projectBom: "${project.outputFolder}/sbom.json",
                                projectTeam: project.teamName,
                                projectType: project.projectType,
                                *:(fileExists("${project.outputFolder}/vex.json") ? [projectVex: "${project.outputFolder}/vex.json"] : [:])
                            )
                        }
                    }
                }
            }
            post {
                failure {
                    script {
                        if (env.BRANCH_NAME == 'main') {
                            slackSend(
                                channel: 'skolegpt',
                                color: 'warning',
                                message: "🚨 Hov, supply-chain gate fejler for ${JOB_NAME} #${BUILD_NUMBER} 🚨 ${BUILD_URL}",
                                tokenCredentialId: 'slack-global-integration-token'
                            )
                        }
                    }
                }
            }
        }
        stage('Build image') {
            steps { script {
                // Work around bug https://issues.jenkins-ci.org/browse/JENKINS-44609 , https://issues.jenkins-ci.org/browse/JENKINS-44789
                sh "docker build -t ${IMAGE} --pull --no-cache ."
                app = docker.image("${IMAGE}")
            } }
        }
        stage('Push to Artifactory') {
           when {
               anyOf {
                   branch 'main'
                   branch 'prod'
               }
           }
            steps {
                script {
                    if (currentBuild.resultIsBetterOrEqualTo('SUCCESS')) {
                        docker.withRegistry("${REPOSITORY}", 'docker') {
                            app.push()
                            app.push("latest")
                        }
                    }
                } }
        }
        stage("update staging version number") {
			agent {
				docker {
					label 'devel12'
					image "docker-dbc.artifacts.dbccloud.dk/build-env"
					alwaysPull true
				}
			}
			when {
				branch "main"
			}
			steps {
				sh "set-new-version configuration.yml ${env.GITLAB_PRIVATE_TOKEN} ai/chat-bib-secrets ${env.DOCKER_TAG} -b staging"
                sh "set-new-version configuration.yml ${env.GITLAB_PRIVATE_TOKEN} ai/chat-bib-secrets ${env.DOCKER_TAG} -b skolegpt-staging"

			}
		}
    }
    post {
        always {
               sh """
                    echo Clean up
                    #docker-compose -f docker-compose-cypress.yml -p ${DOCKER_COMPOSE_NAME} down -v
                    docker rmi $IMAGE
                """
        }  
    }
}
