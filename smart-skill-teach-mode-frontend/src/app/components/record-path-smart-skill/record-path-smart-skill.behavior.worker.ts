import {
    registerSmartSkillBehavior,
    ScriptBuilder,
    SmartSkillBehaviors,
    SmartSkillInstance,
    SmartSkillsBehaviorAPI,
    RobotPositionService,
    JointPositions,
    AddBlockChildNode,
    BlockEnum,
    InsertionEnum,
    AddNode,
} from '@universal-robots/contribution-api';
import { Subscription } from 'rxjs';
import { PathPlaybackProgramNodeNode } from '../path-playback-program-node/path-playback-program-node.node';

// Module-level variables to store recording state
let recordingSubscription: Subscription | null = null;
let recordedJointAngles: number[][] = [];
let recordingFrequency = 100; // 100Hz
let isRecording = false;

// Independent createProgramNode function that can be called directly
const createProgramNode = async (instance: SmartSkillInstance, data: any[]) => {
    
    // Target frequency after downsampling
    const downSampledFrequency: number = 5;
    
    // Array for holding the movement we want to replay
    let jointAngles: number[][] = [];
    
    if (data.length > 0) {
        console.log('✅ Processing recorded data...');
        
        // Extract joint angles from data
        data.forEach((element) => {
            jointAngles.push(element.target_q || element);
        });
        
        // Downsample the data
        jointAngles = simpleDownsampleToFrequency(
            jointAngles, 
            downSampledFrequency, 
            recordingFrequency
        );
        
        console.log('✅ Downsampled to', jointAngles.length, 'points');
    } else {
        console.warn('⚠️ No data recorded!');
    }

    console.log('🔨 Creating program node...');
    const api = new SmartSkillsBehaviorAPI(self);
    
    // Create a program node to be directly inserted in the program tree
    const myCreatedNode = (await api.builder.createNode(
        'universal-robots-smart-skill-teach-mode-path-playback-program-node',
    )) as PathPlaybackProgramNodeNode;
    
    // Pass the processed data to the program node
    myCreatedNode.parameters.jointAngles = jointAngles;
    myCreatedNode.parameters.sampleFrequency = downSampledFrequency;
    
    console.log('✅ Program node created successfully!');
    console.log('📦 Node parameters:', myCreatedNode.parameters);
    
    return myCreatedNode;
};

const behaviors: SmartSkillBehaviors = {
    // factory is required
    factory: () => {
        console.log('🏭 Smart Skill factory called - Creating instance');
        return {
            type: 'universal-robots-smart-skill-teach-mode-record-path-smart-skill',
            name: 'Record Path Smart Skill',
            parameters: {},
            // Note: We're not using RTDE recording anymore, but keeping for compatibility
            recordingFrequency: recordingFrequency,
            recordingSignals: [], // Empty - not using RTDE
        };
    },

    // startExecution is required
    startExecution: (instance) => {
        console.log('🚀 startExecution called - Starting Smart Skill recording');
        // console.log('📝 Instance:', instance);
        
        // Reset recorded data
        recordedJointAngles = [];
        isRecording = true;
        
        // Create RobotPositionService to get joint positions
        const api = new SmartSkillsBehaviorAPI(self);
        const robotPositionService = api.robotPositionService;
        
        // Start collecting joint positions
        console.log('📊 Starting to collect joint positions at', recordingFrequency, 'Hz');
        
        let sampleCount = 0;
        const intervalMs = 1000 / recordingFrequency; // e.g., 10ms for 100Hz
        
        // Subscribe to joint positions observable
        recordingSubscription = robotPositionService.getJointPositions().subscribe({
            next: (jointPositions: JointPositions) => {
                if (isRecording) {
                    // Convert JointPositions to array format
                    const angles = [
                        jointPositions.base,
                        jointPositions.shoulder,
                        jointPositions.elbow,
                        jointPositions.wrist1,
                        jointPositions.wrist2,
                        jointPositions.wrist3
                    ];
                    recordedJointAngles.push(angles);
                    sampleCount++;
                    
                    if (sampleCount % 100 === 0) {
                        console.log('📊 Recorded', sampleCount, 'samples');
                    }
                }
            },
            error: (err) => {
                console.error('❌ Error collecting joint positions:', err);
            }
        });
        
        console.log('✅ Data collection started');
        
        // Build the script for robot execution
        const builder = new ScriptBuilder();
        builder.addStatements('freedrive_mode()');
        builder.beginWhile('True');
        builder.sync();
        builder.end();
        
        return builder;
    },

    // stopExecution is optional
    stopExecution: async (instance) => {
        console.log('🛑 stopExecution called - Stopping Smart Skill recording');
        
        // Stop recording
        isRecording = false;
        
        // Unsubscribe from joint positions
        if (recordingSubscription) {
            recordingSubscription.unsubscribe();
            recordingSubscription = null;
            console.log('✅ Stopped collecting joint positions');
        }
        
        console.log('📊 Total recorded samples:', recordedJointAngles.length);
        console.log('📊 First sample:', recordedJointAngles[0]);
        console.log('📊 Last sample:', recordedJointAngles[recordedJointAngles.length - 1]);
        
        // Directly call createProgramNode function
        console.log('🔨 Calling createProgramNode...');
        
        try {
            // Get API instance
            const api = new SmartSkillsBehaviorAPI(self);
            
            // Call the createProgramNode function directly with collected data
            const programNode = await createProgramNode(instance, recordedJointAngles);
            console.log('✅ Program node created:', programNode);
            
            // Insert the node into the main program at the last position
            const addNode: AddBlockChildNode = {
                block: BlockEnum.MAIN_PROGRAM,
                insertionRelativeToBlock: InsertionEnum.INTO_LAST,
                node: programNode,
                changeSelection: true  // Select the newly added node
                // insertionRelativeToPivotNode: InsertionEnum.INTO_LAST,
                // pivotNodeId: programNode.id,
                // node: programNode,
                // changeSelection: true
            };
            
            await api.programTreeService.addBlockChildNode(addNode);
            console.log('✅ Program node inserted into main program');
            
        } catch (error) {
            console.error('❌ Error creating/inserting program node:', error);
        }
        
        const builder = new ScriptBuilder();
        builder.addStatements('end_freedrive_mode()');
        return builder;
    },

    // Note: createProgramNode is defined as a module-level function above and called directly in stopExecution
    // Keeping this for framework compatibility, but it won't be called in our implementation
    // createProgramNode: createProgramNode,

    // Parameters:
    //  instance: This Smart skills node containing its parameter data.
    //  data: Data recorded during Smart skill activation.
    // Return: Promise<ScriptBuilder>

    async undo(instance: SmartSkillInstance, data: any[]): Promise<ScriptBuilder> {
        const undoScriptBuilder = new ScriptBuilder();
        const targetPosition = data[0]?.target_q || data[0];
        undoScriptBuilder.append(buildMoveScript(targetPosition));
        return undoScriptBuilder;
    },

    // Parameters:
    //  instance: This Smart skills node containing its parameter data.
    //  data: Data recorded during Smart skill activation.
    // Return: Promise<ScriptBuilder>

    async redo(instance: SmartSkillInstance, data: any[]): Promise<ScriptBuilder> {
        const redoScriptBuilder = new ScriptBuilder();
        const targetPosition = data[data.length - 1]?.target_q || data[data.length - 1];
        redoScriptBuilder.append(buildMoveScript(targetPosition));
        return redoScriptBuilder;
    },
};

// Simple function to downsample the recorded data
function simpleDownsampleToFrequency(
    jointAngles: number[][], 
    downSampledFrequency: number, 
    frequency: number
) {
    let downsampledData: number[][] = [];
    const factor = Math.floor(frequency / downSampledFrequency);
    
    for (let x = 0; x < jointAngles.length; x += factor) {
        downsampledData.push(jointAngles[x]);
    }
    
    // Make sure the end position is added
    if (jointAngles.length > 0) {
        downsampledData.push(jointAngles[jointAngles.length - 1]);
    }
    
    return downsampledData;
}

function buildMoveScript(targetPosition: any): ScriptBuilder {
    const builder = new ScriptBuilder();
    if (targetPosition && Array.isArray(targetPosition) && targetPosition.length === 6) {
        builder.movej(targetPosition, 0.5, 0.5);
    } else {
        builder.addRaw('popup("No valid data for undo/redo")');
    }
    return builder;
}

registerSmartSkillBehavior(behaviors);
