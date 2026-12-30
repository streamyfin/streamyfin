// Named imports, which Metro loads on first use: a TV imports this module for
// the task names alone. A namespace import would load both at launch.
import { registerTaskAsync, unregisterTaskAsync } from "expo-background-task";
import { isTaskRegisteredAsync } from "expo-task-manager";
import { Platform } from "react-native";
import {
  SESSIONS_TASK_INTERVAL_KEY,
  SESSIONS_TASK_INTERVAL_MINUTES,
} from "@/constants/Notifications";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";

export const BACKGROUND_FETCH_TASK = "background-fetch";
export const BACKGROUND_FETCH_TASK_SESSIONS = "background-fetch-sessions";

export async function registerBackgroundFetchAsync(): Promise<boolean> {
  if (Platform.isTV) {
    console.log("Background tasks are not used on TV");
    return false;
  }

  try {
    // Check if task is already registered
    const isRegistered = await isTaskRegisteredAsync(BACKGROUND_FETCH_TASK);
    if (isRegistered) {
      console.log("Background fetch task already registered");
      return true;
    }

    await unregisterTaskAsync(BACKGROUND_FETCH_TASK);
    const minimumInterval = Platform.OS === "android" ? 600 : 900;
    await registerTaskAsync(BACKGROUND_FETCH_TASK, {
      minimumInterval,
    });
    console.log("Successfully registered background fetch task");
    return true;
  } catch (error) {
    // Log error but don't throw - background fetch is not critical
    console.warn("Failed to register background fetch task:", error);
    writeErrorLog("Error registering background fetch task", error);
    return false;
  }
}

export async function unregisterBackgroundFetchAsync(): Promise<boolean> {
  if (Platform.isTV) return false;
  try {
    await unregisterTaskAsync(BACKGROUND_FETCH_TASK);
    console.log("Successfully unregistered background fetch task");
    return true;
  } catch (error) {
    // Log error but don't throw - unregistering is not critical
    console.warn("Failed to unregister background fetch task:", error);
    writeErrorLog("Error unregistering background fetch task", error);
    return false;
  }
}

// Registration and unregistration must not interleave: a slow earlier call
// would otherwise land after a later one decided the opposite.
let sessionsTaskChain: Promise<unknown> = Promise.resolve();
const enqueueSessionsTask = (op: () => Promise<boolean>): Promise<boolean> => {
  const next = sessionsTaskChain.then(op);
  sessionsTaskChain = next.catch(() => {});
  return next;
};

async function unregisterBackgroundFetchAsyncSessionsNow(): Promise<boolean> {
  if (Platform.isTV) return false;
  try {
    await unregisterTaskAsync(BACKGROUND_FETCH_TASK_SESSIONS);
    storage.remove(SESSIONS_TASK_INTERVAL_KEY);
    console.log("Successfully unregistered background fetch sessions task");
    return true;
  } catch (error) {
    // Log error but don't throw - unregistering is not critical
    console.warn("Failed to unregister background fetch sessions task:", error);
    writeErrorLog("Error unregistering background fetch sessions task", error);
    return false;
  }
}

async function registerBackgroundFetchAsyncSessionsNow(): Promise<boolean> {
  if (Platform.isTV) {
    console.log("Background tasks are not used on TV");
    return false;
  }

  try {
    // Check if task is already registered
    const isRegistered = await isTaskRegisteredAsync(
      BACKGROUND_FETCH_TASK_SESSIONS,
    );
    // Registering restarts the schedule on Android, so a task already running
    // at this interval is left alone. One registered by a build that passed
    // seconds (600, 900: ten and fifteen hours) is registered again once.
    if (
      isRegistered &&
      storage.getNumber(SESSIONS_TASK_INTERVAL_KEY) ===
        SESSIONS_TASK_INTERVAL_MINUTES
    ) {
      console.log("Background fetch sessions task already registered");
      return true;
    }

    await unregisterTaskAsync(BACKGROUND_FETCH_TASK_SESSIONS);
    await registerTaskAsync(BACKGROUND_FETCH_TASK_SESSIONS, {
      minimumInterval: SESSIONS_TASK_INTERVAL_MINUTES,
    });
    storage.set(SESSIONS_TASK_INTERVAL_KEY, SESSIONS_TASK_INTERVAL_MINUTES);
    console.log("Successfully registered background fetch sessions task");
    return true;
  } catch (error) {
    // Log error but don't throw - background fetch is not critical
    console.warn("Failed to register background fetch sessions task:", error);
    writeErrorLog("Error registering background fetch sessions task", error);
    return false;
  }
}

export const registerBackgroundFetchAsyncSessions = () =>
  enqueueSessionsTask(registerBackgroundFetchAsyncSessionsNow);
export const unregisterBackgroundFetchAsyncSessions = () =>
  enqueueSessionsTask(unregisterBackgroundFetchAsyncSessionsNow);
