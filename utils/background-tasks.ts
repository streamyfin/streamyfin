import { Platform } from "react-native";
import {
  SESSIONS_TASK_INTERVAL_KEY,
  SESSIONS_TASK_INTERVAL_MINUTES,
} from "@/constants/Notifications";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";

// Lazy requires: this module is imported on TV only for the task-name
// constants, and a namespace import of expo-task-manager would bypass Metro's
// inlineRequires.
const BackgroundTaskModule = Platform.isTV
  ? null
  : require("expo-background-task");
const TaskManagerModule = Platform.isTV ? null : require("expo-task-manager");

export const BACKGROUND_FETCH_TASK = "background-fetch";
export const BACKGROUND_FETCH_TASK_SESSIONS = "background-fetch-sessions";

export async function registerBackgroundFetchAsync(): Promise<boolean> {
  if (!BackgroundTaskModule) {
    console.log(
      "BackgroundTask module not available (TV platform or not supported)",
    );
    return false;
  }

  try {
    // Check if task is already registered
    const isRegistered = await TaskManagerModule!.isTaskRegisteredAsync(
      BACKGROUND_FETCH_TASK,
    );
    if (isRegistered) {
      console.log("Background fetch task already registered");
      return true;
    }

    await BackgroundTaskModule!.unregisterTaskAsync(BACKGROUND_FETCH_TASK);
    const minimumInterval = Platform.OS === "android" ? 600 : 900;
    await BackgroundTaskModule!.registerTaskAsync(BACKGROUND_FETCH_TASK, {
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
  if (!BackgroundTaskModule) return false;
  try {
    await BackgroundTaskModule!.unregisterTaskAsync(BACKGROUND_FETCH_TASK);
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
  if (!BackgroundTaskModule) return false;
  try {
    await BackgroundTaskModule!.unregisterTaskAsync(
      BACKGROUND_FETCH_TASK_SESSIONS,
    );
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
  if (!BackgroundTaskModule) {
    console.log(
      "BackgroundTask module not available (TV platform or not supported)",
    );
    return false;
  }

  try {
    // Check if task is already registered
    const isRegistered = await TaskManagerModule!.isTaskRegisteredAsync(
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

    await BackgroundTaskModule!.unregisterTaskAsync(
      BACKGROUND_FETCH_TASK_SESSIONS,
    );
    await BackgroundTaskModule!.registerTaskAsync(
      BACKGROUND_FETCH_TASK_SESSIONS,
      { minimumInterval: SESSIONS_TASK_INTERVAL_MINUTES },
    );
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
